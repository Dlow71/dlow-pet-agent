use crate::{
    assets::{Asset, MAX_ASSET_BYTES},
    now_ms, AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub run_id: String,
    pub capability: String,
    pub summary: String,
    pub created_at: i64,
    pub once: bool,
}
pub struct PendingApproval {
    pub public: Approval,
    pub scope: String,
    pub sender: oneshot::Sender<bool>,
}

impl AppState {
    fn require_capability(&self, name: &str) -> Result<(), String> {
        if !matches!(name, "office" | "browser" | "computer") {
            return Err("Unknown capability".into());
        }
        if self.settings()?["capabilities"][name] != true {
            return Err(format!("Enable the {name} capability in Settings first"));
        }
        if name == "computer" && !cfg!(any(target_os = "macos", target_os = "windows")) {
            return Err("Codex Computer Use requires Windows or macOS.".into());
        }
        Ok(())
    }

    fn task_identity(&self, request: &Value) -> Result<(String, String), String> {
        let current = self.run.lock().unwrap();
        let run = current
            .as_ref()
            .filter(|run| matches!(run.status.as_str(), "running" | "starting"))
            .ok_or("No active task is authorized to call a tool")?;
        if request["runId"] != run.id || request["sessionId"] != run.session_id {
            return Err("Tool request belongs to another task".into());
        }
        Ok((run.id.clone(), run.session_id.clone()))
    }

    pub fn end_task_permissions(&self, run_id: &str) {
        self.decisions
            .lock()
            .unwrap()
            .retain(|scope, _| !scope.starts_with(&format!("{run_id}:")));
        let ids: Vec<_> = self
            .approvals
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, pending)| pending.public.run_id == run_id)
            .map(|(id, _)| id.clone())
            .collect();
        let mut pending = self.approvals.lock().unwrap();
        for id in ids {
            if let Some(approval) = pending.remove(&id) {
                let _ = approval.sender.send(false);
            }
        }
    }

    async fn approval(
        &self,
        app: &AppHandle,
        run_id: &str,
        capability: &str,
        scope: &str,
        summary: String,
    ) -> Result<(), String> {
        let once = scope.starts_with("action:");
        let scope = format!("{run_id}:{capability}:{scope}");
        if let Some(allowed) = self.decisions.lock().unwrap().get(&scope).copied() {
            return if allowed {
                Ok(())
            } else {
                Err("The user denied this task permission".into())
            };
        }
        let id = Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        let approval = Approval {
            id: id.clone(),
            run_id: run_id.into(),
            capability: capability.into(),
            summary: summary.chars().take(1000).collect(),
            created_at: now_ms(),
            once,
        };
        self.approvals.lock().unwrap().insert(
            id.clone(),
            PendingApproval {
                public: approval,
                scope: scope.clone(),
                sender,
            },
        );
        let _ = app.emit("host-changed", ());
        let _ = app.emit("approval-requested", ());
        let result = tokio::time::timeout(Duration::from_secs(120), receiver).await;
        self.approvals.lock().unwrap().remove(&id);
        let _ = app.emit("host-changed", ());
        match result {
            Ok(Ok(true)) => Ok(()),
            Ok(Ok(false)) => Err("The user denied this task permission".into()),
            _ => Err("Permission request expired; no permission was granted".into()),
        }
    }

    pub async fn execute_capability(
        self: &Arc<Self>,
        app: &AppHandle,
        request: &Value,
    ) -> Result<Value, String> {
        let (run_id, session_id) = self.task_identity(request)?;
        let args = &request["args"];
        match request["name"].as_str() {
            Some("reload_skills") => {
                let workspace = self.workspace(&session_id)?;
                let result = crate::skills::refresh(app, self, &workspace).await?;
                self.task_identity(request)?;
                Ok(result)
            }
            Some("computer_describe") | Some("computer_execute") => {
                self.require_capability("computer")?;
                if self.settings()?["provider"]["vision"] != true {
                    return Err(
                        "Enable image input for a vision-capable model before using Computer Use"
                            .into(),
                    );
                }
                let execute = request["name"] == "computer_execute";
                if execute {
                    validate_computer_request(args)?;
                    self.approval(app, &run_id, "computer", "control",
                        "允许本任务读取屏幕并控制电脑？这包含应用、浏览器，以及当前用户可访问的文件和网络；不是按应用隔离的沙箱。截图会发送给当前模型服务并随对话保存。可随时停止任务。\nAllow this task to read the screen and control the computer? This includes apps, browsers, and files/network accessible to your OS user. This is not an app sandbox. Screenshots go to your model service and are saved with the conversation. Stop the task at any time.".into()).await?;
                    self.task_identity(request)?;
                    self.require_capability("computer")?;
                }
                let paths = crate::computer::service_paths(app, &self.data_dir)?;
                self.computer
                    .request(
                        &paths,
                        if execute { "execute" } else { "describe" },
                        args.clone(),
                        Some(&run_id),
                    )
                    .await
            }
            Some("check_capability") => {
                self.require_capability(args["capability"].as_str().unwrap_or(""))?;
                Ok(json!({"allowed":true}))
            }
            Some("request_approval") => {
                let capability = args["capability"].as_str().ok_or("Missing capability")?;
                self.require_capability(capability)?;
                if capability != "browser" {
                    return Err("Unsupported approval category".into());
                }
                let origin = args["origin"].as_str().ok_or("Missing browser origin")?;
                let url = reqwest::Url::parse(origin).map_err(|_| "Invalid browser origin")?;
                if !matches!(url.scheme(), "http" | "https")
                    || url.origin().ascii_serialization() != origin
                {
                    return Err("Use a valid HTTP(S) origin".into());
                }
                let access = if args["access"] == "action" {
                    "action"
                } else if args["access"] == "read" {
                    "read"
                } else {
                    "write"
                };
                let detail = args["summary"].as_str().unwrap_or("Browser action");
                let scope = if access == "action" {
                    format!(
                        "action:{origin}:{}",
                        request["operationId"]
                            .as_str()
                            .ok_or("Missing action identity")?
                    )
                } else {
                    format!("{access}:{origin}")
                };
                self.approval(app,&run_id,"browser",&scope,format!("{}\n{}\n{}",if access=="read"{"允许本任务访问并读取此站点 / Allow this task to visit and read this site"}else if access=="action"{"请单独确认这次提交、保存或敏感操作 / Confirm this submission, save or sensitive action separately"}else{"允许本任务在此站点填写和点击；提交、删除等操作会另行确认 / Allow this task to fill and click; submissions and sensitive actions require separate confirmation"},origin,detail)).await?;
                self.task_identity(request)?;
                self.require_capability(capability)?;
                Ok(json!({"allowed":true}))
            }
            Some("read_image_attachment") => {
                let store = self.store.lock().unwrap();
                let (asset, bytes) = self.vault.read(
                    &store,
                    args["assetId"].as_str().ok_or("Missing file ID")?,
                    &session_id,
                )?;
                let mime = asset
                    .image_mime_type()
                    .ok_or("Select a PNG, JPEG or WebP image")?;
                Ok(json!({"mimeType":mime,"dataBase64":STANDARD.encode(bytes)}))
            }
            Some("read_asset") => {
                self.require_capability("office")?;
                self.vault.read_json(
                    &self.store.lock().unwrap(),
                    args["assetId"].as_str().ok_or("Missing file ID")?,
                    &session_id,
                )
            }
            Some("create_artifact") => {
                self.require_capability("office")?;
                let encoded = args["dataBase64"].as_str().ok_or("Missing output bytes")?;
                if encoded.len() > MAX_ASSET_BYTES * 4 / 3 + 4 {
                    return Err("Output exceeds 8 MiB".into());
                }
                let bytes = STANDARD
                    .decode(encoded)
                    .map_err(|_| "Invalid output encoding")?;
                let asset = self.vault.create(
                    &self.store.lock().unwrap(),
                    &session_id,
                    args["name"].as_str().ok_or("Missing output file name")?,
                    "artifact",
                    &bytes,
                    request["operationId"].as_str(),
                    None,
                )?;
                let _ = app.emit("artifact-created", &asset);
                Ok(json!(asset))
            }
            Some("register_browser_process") => {
                self.require_capability("browser")?;
                let pid = args["pid"]
                    .as_u64()
                    .filter(|pid| *pid > 1 && *pid <= i32::MAX as u64)
                    .ok_or("Invalid browser process")? as u32;
                self.runtime.register_browser(pid)?;
                Ok(json!({"registered":true}))
            }
            _ => self.store.lock().unwrap().execute_tool(request, now_ms()),
        }
    }
}

fn validate_computer_request(args: &Value) -> Result<(), String> {
    if !matches!(args["tool"].as_str(), Some("js" | "js_reset"))
        || !args["arguments"].is_object()
        || args.as_object().is_none_or(|args| {
            args.keys()
                .any(|key| !matches!(key.as_str(), "tool" | "arguments"))
        })
    {
        return Err("Invalid Computer Use request".into());
    }
    let input = &args["arguments"];
    if input.as_object().unwrap().keys().any(|key| {
        args["tool"] == "js_reset" || !matches!(key.as_str(), "code" | "title" | "timeout_ms")
    }) {
        return Err("Unsupported Computer Use argument".into());
    }
    if serde_json::to_vec(input).map_err(|e| e.to_string())?.len() > 90000 {
        return Err("Computer Use request is too large".into());
    }
    if let Some(code) = input.get("code") {
        if code
            .as_str()
            .is_none_or(|code| code.chars().count() > 64000)
        {
            return Err("Invalid Computer Use code".into());
        }
    }
    if let Some(timeout) = input.get("timeout_ms") {
        if timeout.as_u64().is_none_or(|ms| !(1..=60000).contains(&ms)) {
            return Err("Invalid Computer Use timeout".into());
        }
    }
    if let Some(title) = input.get("title") {
        if title
            .as_str()
            .is_none_or(|title| title.is_empty() || title.chars().count() > 80)
        {
            return Err("Invalid Computer Use title".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod computer_tests {
    use super::*;

    #[test]
    fn computer_validation_preserves_supported_calls_and_rejects_unbounded_or_unknown_arguments() {
        for valid in [
            json!({"tool":"js","arguments":{"code":"await cua.getApp('Calculator')","title":"Checking Calculator","timeout_ms":60000}}),
            json!({"tool":"js_reset","arguments":{}}),
            json!({"tool":"js","arguments":{}}),
        ] {
            assert!(validate_computer_request(&valid).is_ok());
        }
        for invalid in [
            json!({"tool":"shell","arguments":{}}),
            json!({"tool":"js","arguments":[]}),
            json!({"tool":"js_reset","arguments":{"code":"1"}}),
            json!({"tool":"js","arguments":{"code":false}}),
            json!({"tool":"js","arguments":{"code":"x".repeat(64001)}}),
            json!({"tool":"js","arguments":{"timeout_ms":60001}}),
            json!({"tool":"js","arguments":{"timeout_ms":0}}),
            json!({"tool":"js","arguments":{"timeout_ms":1.5}}),
            json!({"tool":"js","arguments":{"title":"x".repeat(81)}}),
            json!({"tool":"js","arguments":{"env":{"API_KEY":"fixture"}}}),
            json!({"tool":"js","arguments":{},"executable":"/bin/sh"}),
        ] {
            assert!(validate_computer_request(&invalid).is_err(), "{invalid}");
        }
    }
}

#[tauri::command]
pub fn resolve_approval(
    app: AppHandle,
    state: State<Arc<AppState>>,
    id: String,
    allow: bool,
) -> Result<(), String> {
    let pending = state
        .approvals
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or("This permission request has already ended")?;
    if !state.run.lock().unwrap().as_ref().is_some_and(|run| {
        run.id == pending.public.run_id && matches!(run.status.as_str(), "running" | "starting")
    }) {
        return Err("This task is no longer running".into());
    }
    state.decisions.lock().unwrap().insert(pending.scope, allow);
    let _ = pending.sender.send(allow);
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn choose_files(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
) -> Result<Vec<Asset>, String> {
    Uuid::parse_str(&session_id).map_err(|_| "Invalid conversation")?;
    let session_exists: bool = state
        .store
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 UNION ALL SELECT 1 FROM conversation_drafts WHERE id=?1)",
            [&session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !session_exists {
        return Err("Conversation does not exist".into());
    }
    let files = app
        .dialog()
        .file()
        .add_filter(
            "Documents and images",
            &[
                "txt", "md", "csv", "json", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp",
            ],
        )
        .blocking_pick_files()
        .unwrap_or_default();
    if files.len() > 4 {
        return Err("Select at most four files per import".into());
    }
    let mut imported = Vec::new();
    for file in files {
        let path = file.into_path().map_err(|_| "Choose a local file")?;
        let asset = state
            .vault
            .import(&state.store.lock().unwrap(), &path, &session_id)?;
        imported.push(asset);
    }
    let _ = app.emit("host-changed", ());
    Ok(imported)
}

#[tauri::command]
pub fn open_asset(app: AppHandle, state: State<Arc<AppState>>, id: String) -> Result<(), String> {
    let path = state.vault.path(&state.store.lock().unwrap(), &id)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn upload_asset(
    app: AppHandle,
    state: State<Arc<AppState>>,
    session_id: String,
    name: String,
    data_base64: String,
) -> Result<Asset, String> {
    let store = state.store.lock().unwrap();
    let exists: bool = store
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 UNION ALL SELECT 1 FROM conversation_drafts WHERE id=?1)",
            [&session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("Conversation does not exist".into());
    }
    if data_base64.len() > MAX_ASSET_BYTES * 4 / 3 + 4 {
        return Err("File exceeds 8 MiB".into());
    }
    let bytes = STANDARD
        .decode(data_base64)
        .map_err(|_| "Invalid file encoding")?;
    let asset = state
        .vault
        .create(&store, &session_id, &name, "attachment", &bytes, None, None)?;
    let _ = app.emit("host-changed", ());
    Ok(asset)
}

#[tauri::command]
pub async fn preview_asset(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    cursor: Option<u64>,
) -> Result<Value, String> {
    let (asset, bytes) = {
        let store = state.store.lock().unwrap();
        let meta = state.vault.get(&store, &id)?;
        state.vault.read(&store, &id, &meta.session_id)?
    };
    if let Some(mime) = asset.image_mime_type() {
        return Ok(
            json!({"type":"image","src":format!("data:{mime};base64,{}",STANDARD.encode(bytes)),"blocks":[],"nextCursor":null}),
        );
    }
    if !matches!(
        asset.extension.as_str(),
        "txt" | "md" | "csv" | "json" | "docx" | "xlsx" | "pptx"
    ) {
        return Err("Use the default image viewer for this output".into());
    }
    crate::runtime::Runtime::ensure(&state, &app).await?;
    *state.runtime.last_activity.lock().unwrap() = now_ms();
    state.runtime.request("inspect_file",json!({"extension":asset.extension,"dataBase64":STANDARD.encode(bytes),"cursor":cursor.unwrap_or(0)})).await
}

#[tauri::command]
pub async fn export_asset(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<bool, String> {
    let (asset, bytes) = {
        let store = state.store.lock().unwrap();
        let meta = state.vault.get(&store, &id)?;
        state.vault.read(&store, &id, &meta.session_id)?
    };
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name(&asset.name)
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "Choose a local output path")?;
    let parent = path.parent().ok_or("Choose an output directory")?;
    let temp = parent.join(format!(".dlow-export-{}", Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let write = (|| {
        use std::io::Write;
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        std::fs::rename(&temp, &path)
    })();
    if write.is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err("Cannot save to the selected location".into());
    }
    Ok(true)
}
