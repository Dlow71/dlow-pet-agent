use crate::{runtime::Runtime, store::Store, AppState};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

const KEY: &str = "skills_catalog_v1";
const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: String,
    pub version: String,
    pub hash: String,
    pub mode: String,
    pub requirements: Vec<String>,
    pub compatibility: String,
    pub issue: Option<String>,
    pub manual_only: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub discovered: bool,
    editor: Option<PathBuf>,
    snapshot: PathBuf,
}

pub fn records(store: &Store) -> Result<Vec<SkillRecord>, String> {
    store
        .get(KEY)?
        .map(|text| {
            serde_json::from_str(&text)
                .map_err(|_| "Skill catalog is damaged; it has been preserved".into())
        })
        .unwrap_or(Ok(vec![]))
}

fn save(store: &Store, skills: &[SkillRecord]) -> Result<(), String> {
    store.set(
        KEY,
        &serde_json::to_string(skills).map_err(|e| e.to_string())?,
    )
}

fn ensure_auto_capacity(skills: &[SkillRecord], id: &str) -> Result<(), String> {
    if skills
        .iter()
        .filter(|item| item.id != id && !item.archived && item.mode == "auto")
        .count()
        >= 20
    {
        return Err("At most 20 skills can match automatically".into());
    }
    Ok(())
}

pub fn public(skill: &SkillRecord) -> Value {
    let mut value = serde_json::to_value(skill).unwrap();
    value.as_object_mut().unwrap().remove("editor");
    value.as_object_mut().unwrap().remove("snapshot");
    value
}

pub fn catalog(store: &Store) -> Result<Value, String> {
    Ok(Value::Array(records(store)?.iter().map(public).collect()))
}

pub fn bindings(store: &Store, settings: &Value, workspace: &Value) -> Result<Value, String> {
    Ok(Value::Array(
        records(store)?
            .into_iter()
            .filter(|skill| {
                !skill.archived
                    && skill.mode != "off"
                    && skill.issue.is_none()
                    && skill
                        .requirements
                        .iter()
                        .all(|requirement| match requirement.as_str() {
                            "office" | "browser" | "computer" => {
                                settings["capabilities"][requirement] == true
                            }
                            "commands" => commands_allowed(settings, workspace),
                            _ => false,
                        })
            })
            .map(|skill| {
                let mut value = public(&skill);
                value["root"] = json!(skill.snapshot);
                value
            })
            .collect(),
    ))
}

pub fn commands_allowed(settings: &Value, workspace: &Value) -> bool {
    if crate::access::full(settings) {
        return true;
    }
    if workspace["root"].is_string() {
        workspace["commands"] == true
    } else {
        settings["capabilities"]["local"] != false
    }
}

pub fn execution_context(
    app: &AppHandle,
    state: &AppState,
    workspace: &Value,
) -> Result<Value, String> {
    let default_root = state.data_dir.join("agent-workspace");
    let install = default_root.join(".agents/skills");
    directory(&install)?;
    let cwd = workspace["root"]
        .as_str()
        .map(PathBuf::from)
        .unwrap_or(default_root);
    let mut directories = Vec::new();
    if workspace["root"].is_string() {
        for ancestor in cwd.ancestors() {
            directories.push(ancestor.join(".agents/skills"));
            directories.push(ancestor.join(".pi/skills"));
            if ancestor.join(".git").exists() {
                break;
            }
        }
    }
    directories.push(install.clone());
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    directories.push(home.join(".agents/skills"));
    directories.push(home.join(".pi/agent/skills"));
    Ok(
        json!({"cwd":cwd,"installDir":install,"skillDirs":directories,
        "commands":commands_allowed(&state.settings()?, workspace)}),
    )
}

fn reconcile_discovered(store: &Store, discovered: &[Value]) -> Result<(), String> {
    let mut entries = records(store)?;
    let mut found = Vec::new();
    let mut names = std::collections::HashSet::new();
    let mut shadowed = Vec::new();
    for item in entries.iter().filter(|item| !item.discovered) {
        names.insert(item.name.clone());
    }
    for info in discovered {
        let root = PathBuf::from(
            info["root"]
                .as_str()
                .ok_or("Invalid discovered skill path")?,
        );
        let hash: String = Sha256::digest(root.to_string_lossy().as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let id = format!("discovered.{hash}");
        if found.contains(&id) || shadowed.contains(&id) {
            continue;
        }
        let name = info["name"]
            .as_str()
            .ok_or("Invalid discovered skill name")?;
        // Search order wins; explicit installs also preserve disabled/removed choices.
        if !names.insert(name.to_owned()) {
            shadowed.push(id);
            continue;
        }
        found.push(id.clone());
        let existing = entries.iter().position(|item| item.id == id);
        if existing.is_none() && entries.len() >= 100 {
            continue;
        }
        let previous = existing.map(|index| entries[index].clone());
        let mode = previous
            .as_ref()
            .map(|item| item.mode.clone())
            .unwrap_or_else(|| {
                if info["manualOnly"] != true && ensure_auto_capacity(&entries, &id).is_ok() {
                    "auto".into()
                } else {
                    "manual".into()
                }
            });
        let mut record = from_inspection(id, root.clone(), root, info.clone(), mode)?;
        record.discovered = true;
        record.archived = previous.is_some_and(|item| item.archived);
        if let Some(index) = existing {
            entries[index] = record;
        } else {
            entries.push(record);
        }
    }
    for item in &mut entries {
        if item.discovered && !found.contains(&item.id) {
            item.issue = Some(
                if shadowed.contains(&item.id) {
                    "skill_shadowed"
                } else if item.snapshot.join("SKILL.md").is_file() {
                    "skill_not_available"
                } else {
                    "skill_missing"
                }
                .into(),
            );
        }
    }
    save(store, &entries)
}

pub async fn refresh(
    app: &AppHandle,
    state: &Arc<AppState>,
    workspace: &Value,
) -> Result<Value, String> {
    let execution = execution_context(app, state, workspace)?;
    Runtime::ensure(state, app).await?;
    let result = state
        .runtime
        .request(
            "skill_discover",
            json!({"directories":execution["skillDirs"]}),
        )
        .await?;
    reconcile_discovered(
        &state.store.lock().unwrap(),
        result["skills"]
            .as_array()
            .ok_or("Invalid skill discovery result")?,
    )?;
    let settings = state.settings()?;
    let (bindings, catalog) = {
        let store = state.store.lock().unwrap();
        (bindings(&store, &settings, workspace)?, catalog(&store)?)
    };
    let _ = app.emit("host-changed", ());
    Ok(json!({"skills":bindings,"catalog":catalog,"diagnostics":result["diagnostics"]}))
}

#[tauri::command]
pub async fn refresh_skills(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Wait for the current task before changing skills".into());
    }
    let session = state
        .store
        .lock()
        .unwrap()
        .get("activeSessionId")?
        .unwrap_or_default();
    refresh(&app, &state, &state.workspace(&session)?).await
}

fn directory(path: &Path) -> Result<(), String> {
    if fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink()) {
        return Err("Skill directory must not be a symbolic link".into());
    }
    fs::create_dir_all(path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn write_file(root: &Path, relative: &str, bytes: &[u8]) -> Result<(), String> {
    if relative.is_empty()
        || relative.contains('\\')
        || relative.contains('\0')
        || Path::new(relative)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Unsafe skill resource path".into());
    }
    let path = root.join(relative);
    directory(path.parent().ok_or("Invalid skill resource")?)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|_| "Cannot create skill resource")?;
    file.write_all(bytes).map_err(|e| e.to_string())
}

fn collect(root: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    fn walk(
        root: &Path,
        path: &Path,
        depth: usize,
        files: &mut Vec<(String, Vec<u8>)>,
        total: &mut u64,
    ) -> Result<(), String> {
        if depth > 8 {
            return Err("Skill package is too deeply nested".into());
        }
        for entry in fs::read_dir(path).map_err(|_| "Cannot read skill folder")? {
            let entry = entry.map_err(|e| e.to_string())?;
            if matches!(
                entry.file_name().to_str(),
                Some(".git" | "node_modules" | ".venv" | "venv" | "__pycache__" | ".DS_Store")
            ) || entry.file_name().to_string_lossy().ends_with(".pyc")
            {
                continue;
            }
            let info = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
            if info.file_type().is_symlink() {
                return Err("Skill package contains a symbolic link".into());
            }
            let relative = entry
                .path()
                .strip_prefix(root)
                .map_err(|_| "Skill resource leaves its folder")?
                .to_string_lossy()
                .replace('\\', "/");
            if relative
                .split('/')
                .any(|part| matches!(part, ".git" | "node_modules"))
            {
                return Err("Import a skill folder without .git or node_modules".into());
            }
            if info.is_dir() {
                walk(root, &entry.path(), depth + 1, files, total)?;
            } else {
                if !info.is_file() || files.len() >= 256 || info.len() > MAX_BYTES {
                    return Err("Skill package exceeds file limits".into());
                }
                *total += info.len();
                if *total > MAX_BYTES {
                    return Err("Skill package exceeds 8 MiB".into());
                }
                let bytes = fs::read(entry.path()).map_err(|_| "Cannot read skill resource")?;
                if bytes.len() as u64 != info.len() {
                    return Err("Skill changed during import; try again".into());
                }
                files.push((relative, bytes));
            }
        }
        Ok(())
    }
    if !root.is_dir()
        || fs::symlink_metadata(root)
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
    {
        return Err("Select a regular skill folder".into());
    }
    let mut files = vec![];
    walk(root, root, 0, &mut files, &mut 0)?;
    if !files.iter().any(|(path, _)| path == "SKILL.md") {
        return Err("Select a folder containing SKILL.md".into());
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(files)
}

fn copy(root: &Path, destination: &Path) -> Result<(), String> {
    let files = collect(root)?;
    directory(destination)?;
    for (path, bytes) in files {
        write_file(destination, &path, &bytes)?;
    }
    Ok(())
}

fn freeze(root: &Path) -> Result<(), String> {
    #[cfg(not(unix))]
    let _ = root;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for (path, _) in collect(root)? {
            fs::set_permissions(root.join(path), fs::Permissions::from_mode(0o400))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn seed(store: &Store, data: &Path) -> Result<(), String> {
    let bundles: &[(&str, &str, &str, &str, &[(&str, &str)])] = &[
        ("document-workflow", "Organize documents, improve structure, and create an editable output copy using the built-in Office tools.", "office", include_str!("../../../../assets/skills/document-workflow/SKILL.md"), &[("references/output-checklist.md", include_str!("../../../../assets/skills/document-workflow/references/output-checklist.md"))]),
        ("web-compare", "Compare information from web pages, identify agreements and differences, and cite the actual sources visited.", "browser", include_str!("../../../../assets/skills/web-compare/SKILL.md"), &[]),
        ("project-review", "Make a focused project change, inspect applicable instructions, run meaningful checks, and report the actual result.", "commands", include_str!("../../../../assets/skills/project-review/SKILL.md"), &[]),
    ];
    let mut items = records(store)?;
    for (name, description, requirement, body, resources) in bundles {
        let mut files = vec![("SKILL.md".to_string(), body.as_bytes())];
        files.extend(
            resources
                .iter()
                .map(|(path, body)| (path.to_string(), body.as_bytes())),
        );
        files.sort_by(|a, b| a.0.cmp(&b.0));
        let mut digest = Sha256::new();
        for (path, bytes) in &files {
            digest.update(path.as_bytes());
            digest.update([0]);
            digest.update(bytes.len().to_string().as_bytes());
            digest.update([0]);
            digest.update(bytes);
        }
        let hash: String = digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let root = data.join("skills/bundled").join(&hash);
        if !root.exists() {
            directory(&root)?;
            for (path, bytes) in files {
                write_file(&root, &path, bytes)?;
            }
            freeze(&root)?;
        }
        let id = format!("bundled.{name}");
        let mode = items
            .iter()
            .find(|item| item.id == id)
            .map(|item| item.mode.clone())
            .unwrap_or("auto".into());
        items.retain(|item| item.id != id);
        items.push(SkillRecord {
            id,
            name: name.to_string(),
            description: description.to_string(),
            source: "bundled".into(),
            version: "1.0.0".into(),
            hash,
            mode,
            requirements: vec![requirement.to_string()],
            compatibility: String::new(),
            issue: None,
            manual_only: false,
            archived: false,
            discovered: false,
            editor: None,
            snapshot: root,
        });
    }
    save(store, &items)
}

fn from_inspection(
    id: String,
    editor: PathBuf,
    snapshot: PathBuf,
    value: Value,
    mode: String,
) -> Result<SkillRecord, String> {
    let mut record = value;
    record["id"] = json!(id);
    record["source"] = json!("local");
    record["editor"] = json!(editor);
    record["snapshot"] = json!(snapshot);
    record["mode"] = json!(if record["manualOnly"] == true && mode == "auto" {
        "manual"
    } else {
        &mode
    });
    serde_json::from_value(record).map_err(|_| "Invalid skill metadata from runtime".into())
}

#[tauri::command]
pub async fn choose_skill(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    kind: String,
) -> Result<Value, String> {
    if !matches!(kind.as_str(), "folder" | "zip") {
        return Err("Choose a skill folder or ZIP".into());
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let picker = app.dialog().file().set_title("Import skill / 导入技能");
    if kind == "folder" {
        picker.pick_folder(move |file| {
            let _ = sender.send(file);
        });
    } else {
        picker
            .add_filter("Skill ZIP", &["zip"])
            .pick_file(move |file| {
                let _ = sender.send(file);
            });
    }
    let Some(file) = receiver.await.map_err(|_| "Skill picker closed")? else {
        return Ok(Value::Null);
    };
    let selected = file
        .into_path()
        .map_err(|_| "Choose a local skill package")?;
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Wait for the current task before changing skills".into());
    }
    let id = Uuid::new_v4().to_string();
    let staging = state.data_dir.join("skills/staging").join(&id);
    let editor = state.data_dir.join("skills/local").join(&id);
    let snapshot = state
        .data_dir
        .join("skills/versions")
        .join(Uuid::new_v4().to_string());
    directory(&staging)?;
    let result = async {
        Runtime::ensure(&state, &app).await?;
        if kind == "folder" {
            copy(&selected, &staging)?;
        } else {
            let meta = fs::metadata(&selected).map_err(|_| "Cannot read skill ZIP")?;
            if !meta.is_file() || meta.len() > MAX_BYTES {
                return Err("Skill ZIP exceeds 8 MiB".into());
            }
            let bytes = fs::read(&selected).map_err(|_| "Cannot read skill ZIP")?;
            let files = state
                .runtime
                .request("skill_unpack", json!({"dataBase64":STANDARD.encode(bytes)}))
                .await?;
            let files = files.as_array().ok_or("Invalid skill ZIP result")?;
            if files.len() > 256 {
                return Err("Skill ZIP exceeds file limits".into());
            }
            let mut total = 0;
            for file in files {
                let bytes = STANDARD
                    .decode(
                        file["dataBase64"]
                            .as_str()
                            .ok_or("Invalid skill resource")?,
                    )
                    .map_err(|_| "Invalid skill resource")?;
                total += bytes.len();
                if total > MAX_BYTES as usize {
                    return Err("Skill package exceeds 8 MiB".into());
                }
                write_file(
                    &staging,
                    file["path"].as_str().ok_or("Invalid skill resource path")?,
                    &bytes,
                )?;
            }
        }
        let info = state
            .runtime
            .request("skill_inspect", json!({"root":staging}))
            .await?;
        let mut entries = records(&state.store.lock().unwrap())?;
        if entries.len() >= 100 {
            return Err("At most 100 skills can be installed".into());
        }
        if entries
            .iter()
            .any(|item| item.name == info["name"].as_str().unwrap_or(""))
        {
            return Err("A skill with this name already exists; rename it before importing".into());
        }
        directory(editor.parent().unwrap())?;
        fs::rename(&staging, &editor).map_err(|_| "Cannot install skill")?;
        copy(&editor, &snapshot)?;
        freeze(&snapshot)?;
        let record = from_inspection(id, editor.clone(), snapshot.clone(), info, "manual".into())?;
        entries.push(record.clone());
        save(&state.store.lock().unwrap(), &entries)?;
        let _ = app.emit("host-changed", ());
        Ok(public(&record))
    }
    .await;
    let _ = fs::remove_dir_all(&staging);
    if result.is_err() {
        let _ = fs::remove_dir_all(&editor);
        let _ = fs::remove_dir_all(&snapshot);
    }
    result
}

#[tauri::command]
pub async fn skill_action(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    action: String,
    mode: Option<String>,
) -> Result<Value, String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    let mut entries = records(&state.store.lock().unwrap())?;
    let index = entries
        .iter()
        .position(|item| item.id == id)
        .ok_or("Skill is not installed")?;
    let record = entries[index].clone();
    if action == "content" {
        let text = fs::read_to_string(record.snapshot.join("SKILL.md"))
            .map_err(|_| "Cannot read skill content")?;
        if text.len() > 65536 {
            return Err("Skill content exceeds 64 KiB".into());
        }
        return Ok(json!({"text":text}));
    }
    if action == "open" {
        let path = record.editor.ok_or("Bundled skills are read-only")?;
        app.opener()
            .open_path(path.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|_| "Cannot open skill folder")?;
        return Ok(Value::Null);
    }
    if state.is_busy() {
        return Err("Wait for the current task before changing skills".into());
    }
    match action.as_str() {
        "mode" => {
            let mode = mode.ok_or("Skill mode is required")?;
            if !matches!(mode.as_str(), "auto" | "manual" | "off") {
                return Err("Invalid skill mode".into());
            }
            if record.manual_only && mode == "auto" {
                return Err("This skill supports manual use only".into());
            }
            if mode == "auto" {
                ensure_auto_capacity(&entries, &id)?;
            }
            entries[index].mode = mode;
        }
        "remove" | "restore" => {
            if record.source != "local" {
                return Err("Bundled skills can be disabled but not removed".into());
            }
            if action == "restore" && record.mode == "auto" {
                ensure_auto_capacity(&entries, &id)?;
            }
            entries[index].archived = action == "remove";
        }
        "refresh" => {
            if record.discovered {
                let session = state
                    .store
                    .lock()
                    .unwrap()
                    .get("activeSessionId")?
                    .unwrap_or_default();
                refresh(&app, &state, &state.workspace(&session)?).await?;
                let updated = records(&state.store.lock().unwrap())?
                    .into_iter()
                    .find(|item| item.id == id)
                    .ok_or("Skill is not installed")?;
                return Ok(public(&updated));
            }
            let editor = record
                .editor
                .clone()
                .ok_or("Bundled skills update with the application")?;
            let staging = state
                .data_dir
                .join("skills/staging")
                .join(Uuid::new_v4().to_string());
            let result = async {
                copy(&editor, &staging)?;
                Runtime::ensure(&state, &app).await?;
                let info = state
                    .runtime
                    .request("skill_inspect", json!({"root":staging}))
                    .await?;
                if entries
                    .iter()
                    .any(|item| item.id != id && item.name == info["name"].as_str().unwrap_or(""))
                {
                    return Err(
                        "A skill with this name already exists; rename it before refreshing".into(),
                    );
                }
                let snapshot = state
                    .data_dir
                    .join("skills/versions")
                    .join(Uuid::new_v4().to_string());
                directory(snapshot.parent().unwrap())?;
                freeze(&staging)?;
                fs::rename(&staging, &snapshot).map_err(|_| "Cannot save refreshed skill")?;
                let mut updated = from_inspection(id.clone(), editor, snapshot, info, record.mode)?;
                updated.archived = record.archived;
                Ok::<SkillRecord, String>(updated)
            }
            .await;
            let _ = fs::remove_dir_all(&staging);
            entries[index] = result?;
        }
        _ => return Err("Unknown skill action".into()),
    }
    save(&state.store.lock().unwrap(), &entries)?;
    let _ = app.emit("host-changed", ());
    Ok(public(&entries[index]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    #[test]
    fn discovered_skills_preserve_choices_and_apply_scope_and_command_permissions() {
        let root = std::env::temp_dir().join(format!("dlow-skill-discovery-{}", Uuid::new_v4()));
        directory(&root).unwrap();
        let database = root.join("test.sqlite");
        let store = Store::open(&database).unwrap();
        let info = |folder: &str, name: &str| {
            json!({
                "root":root.join(folder), "name":name, "description":"Fixture script workflow",
                "hash":"fixture-hash", "version":"1", "requirements":["commands"],
                "compatibility":"Python can be prepared by the agent", "issue":null, "manualOnly":false
            })
        };
        let global = info("global", "script-workflow");
        let project = info("project", "script-workflow");
        reconcile_discovered(&store, &[global.clone()]).unwrap();
        let global_id = records(&store).unwrap()[0].id.clone();
        let settings = json!({"capabilities":{"local":true}});
        assert_eq!(
            bindings(&store, &settings, &Value::Null)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            bindings(
                &store,
                &json!({"capabilities":{"local":false}}),
                &Value::Null
            )
            .unwrap(),
            json!([])
        );
        assert_eq!(
            bindings(
                &store,
                &settings,
                &json!({"root":"selected", "commands":false})
            )
            .unwrap(),
            json!([])
        );
        assert_eq!(
            bindings(
                &store,
                &json!({"capabilities":{"local":false}}),
                &json!({"root":"selected", "commands":true})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
            1
        );
        // A selected project's earlier search path shadows an already-known global skill.
        reconcile_discovered(&store, &[project.clone(), global.clone()]).unwrap();
        let entries = records(&store).unwrap();
        assert_eq!(
            entries
                .iter()
                .find(|item| item.id == global_id)
                .unwrap()
                .issue
                .as_deref(),
            Some("skill_shadowed")
        );
        let available = bindings(&store, &settings, &Value::Null).unwrap();
        assert_eq!(available.as_array().unwrap().len(), 1);
        assert_eq!(available[0]["root"], project["root"]);
        // An explicit off/removed choice is retained across discovery and process restart.
        let mut entries = entries;
        for item in &mut entries {
            item.mode = "off".into();
            item.archived = true;
        }
        save(&store, &entries).unwrap();
        drop(store);
        let store = Store::open(&database).unwrap();
        reconcile_discovered(&store, &[project.clone(), global.clone()]).unwrap();
        assert!(records(&store)
            .unwrap()
            .iter()
            .all(|item| item.mode == "off" && item.archived));
        assert_eq!(
            bindings(&store, &settings, &Value::Null).unwrap(),
            json!([])
        );
        reconcile_discovered(&store, &[]).unwrap();
        assert!(records(&store)
            .unwrap()
            .iter()
            .all(|item| item.issue.as_deref() == Some("skill_missing")));
        reconcile_discovered(&store, &[global]).unwrap();
        assert!(records(&store)
            .unwrap()
            .iter()
            .find(|item| item.id == global_id)
            .unwrap()
            .issue
            .is_none());
        drop(store);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn discovered_skills_respect_auto_capacity_and_manual_metadata() {
        let root = std::env::temp_dir().join(format!("dlow-skill-capacity-{}", Uuid::new_v4()));
        directory(&root).unwrap();
        let store = Store::open(&root.join("test.sqlite")).unwrap();
        let values: Vec<Value> = (0..22)
            .map(|index| {
                json!({
                    "root":root.join(format!("skill-{index}")), "name":format!("workflow-{index}"),
                    "description":"Fixture workflow", "hash":"hash", "version":"1",
                    "requirements":[], "compatibility":"", "issue":null, "manualOnly":index == 0
                })
            })
            .collect();
        reconcile_discovered(&store, &values).unwrap();
        let entries = records(&store).unwrap();
        assert_eq!(
            entries.iter().filter(|item| item.mode == "auto").count(),
            20
        );
        assert_eq!(entries[0].mode, "manual");
        assert_eq!(entries[21].mode, "manual");
        drop(store);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn bundled_catalog_survives_restart_and_matches_the_real_runtime_parser() {
        let root = std::env::temp_dir().join(format!("dlow-skill-host-{}", Uuid::new_v4()));
        directory(&root).unwrap();
        let store = Store::open(&root.join("test.sqlite")).unwrap();
        seed(&store, &root).unwrap();
        let mut entries = records(&store).unwrap();
        assert_eq!(entries.len(), 3);
        for entry in &entries {
            assert!(public(entry).get("snapshot").is_none());
            assert!(public(entry).get("editor").is_none());
        }
        let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let mut child =
            Command::new(resources.join(if cfg!(windows) { "node.exe" } else { "node" }))
                .arg(resources.join("runtime.mjs"))
                .arg(root.join("sessions"))
                .env_clear()
                .env("DLOW_PET_RESOURCE_DIR", &resources)
                .envs(crate::platform::worker_environment())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
        for entry in &entries {
            writeln!(
                child.stdin.as_mut().unwrap(),
                "{}",
                json!({"id":entry.id,"method":"skill_inspect","params":{"root":entry.snapshot}})
            )
            .unwrap();
        }
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let mut count = 0;
        while count < entries.len() {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            let response: Value = serde_json::from_str(&line).unwrap();
            if response["kind"] != "response" {
                continue;
            }
            assert_eq!(response["ok"], true, "{response}");
            let entry = entries
                .iter()
                .find(|item| item.id == response["id"].as_str().unwrap())
                .unwrap();
            assert_eq!(response["result"]["hash"], entry.hash);
            assert_eq!(response["result"]["name"], entry.name);
            count += 1;
        }
        let _ = child.kill();
        let _ = child.wait();
        entries[0].mode = "off".into();
        save(&store, &entries).unwrap();
        drop(store);
        let store = Store::open(&root.join("test.sqlite")).unwrap();
        seed(&store, &root).unwrap();
        assert_eq!(
            records(&store)
                .unwrap()
                .iter()
                .find(|entry| entry.id == entries[0].id)
                .unwrap()
                .mode,
            "off"
        );
        let available = bindings(
            &store,
            &json!({"capabilities":{"office":true,"browser":true}}),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(available.as_array().unwrap().len(), 2);
        assert!(available
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == "project-review"));
        let template = entries[0].clone();
        let mut limited: Vec<_> = (0..20)
            .map(|index| SkillRecord {
                id: format!("auto-{index}"),
                mode: "auto".into(),
                archived: false,
                ..template.clone()
            })
            .collect();
        assert!(ensure_auto_capacity(&limited, "restored-skill").is_err());
        assert!(ensure_auto_capacity(&limited, "auto-0").is_ok());
        limited[0].archived = true;
        assert!(ensure_auto_capacity(&limited, "restored-skill").is_ok());
        drop(store);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn managed_copies_preserve_originals_and_reject_escapes_and_symlinks() {
        let root = std::env::temp_dir().join(format!("dlow-skill-copy-{}", Uuid::new_v4()));
        let source = root.join("source");
        let editor = root.join("editor");
        let version = root.join("version");
        directory(&source).unwrap();
        write_file(&source, "SKILL.md", b"original").unwrap();
        write_file(&source, "references/check.md", b"reference").unwrap();
        copy(&source, &editor).unwrap();
        copy(&editor, &version).unwrap();
        freeze(&version).unwrap();
        fs::write(editor.join("SKILL.md"), "changed").unwrap();
        assert_eq!(
            fs::read_to_string(source.join("SKILL.md")).unwrap(),
            "original"
        );
        assert_eq!(
            fs::read_to_string(version.join("SKILL.md")).unwrap(),
            "original"
        );
        assert!(write_file(&editor, "../escape", b"blocked").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(source.join("SKILL.md"), editor.join("outside")).unwrap();
            assert!(copy(&editor, &root.join("unsafe")).is_err());
        }
        let _ = fs::remove_dir_all(root);
    }
}
