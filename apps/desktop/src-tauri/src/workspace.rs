use crate::{runtime::Runtime, store::Store, AppState};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Workspace {
    pub id: String,
    pub root: String,
    pub name: String,
    pub commands: bool,
}

impl Store {
    pub fn migrate_workspaces(&self) -> Result<(), String> {
        self.conn.execute_batch("CREATE TABLE IF NOT EXISTS workspaces (
            id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL, commands INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
        ); CREATE TABLE IF NOT EXISTS session_workspaces (
            session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT
        ); CREATE INDEX IF NOT EXISTS sessions_by_workspace ON session_workspaces(workspace_id);")
            .map_err(|e| e.to_string())?;
        if self.get("workspace_catalog_version")?.as_deref() == Some("1") {
            return Ok(());
        }
        let legacy: Vec<(String, String)> = self
            .conn
            .prepare(
                "SELECT s.id,v.value FROM sessions s JOIN settings v ON v.key='workspace:' || s.id",
            )
            .map_err(|e| e.to_string())?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        let transaction = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        for (session, text) in legacy {
            let value: Value =
                serde_json::from_str(&text).map_err(|_| "Workspace settings are damaged")?;
            if value.is_null() {
                continue;
            }
            let root = value["root"]
                .as_str()
                .filter(|root| !root.is_empty())
                .ok_or("Workspace settings are damaged")?;
            let name = value["name"].as_str().unwrap_or(root);
            let commands = value["commands"].as_bool().unwrap_or(false);
            transaction.execute("INSERT INTO workspaces(id,root,name,commands,created_at) VALUES(?1,?2,?3,?4,?5)
                ON CONFLICT(root) DO UPDATE SET commands=workspaces.commands AND excluded.commands",
                rusqlite::params![uuid::Uuid::new_v4().to_string(),root,name,commands,crate::now_ms()]).map_err(|e| e.to_string())?;
            transaction.execute("INSERT INTO session_workspaces(session_id,workspace_id) SELECT ?1,id FROM workspaces WHERE root=?2",
                rusqlite::params![session,root]).map_err(|e| e.to_string())?;
        }
        transaction.execute("INSERT INTO settings(key,value) VALUES('workspace_catalog_version','1') ON CONFLICT(key) DO UPDATE SET value='1'",[])
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())
    }

    pub fn workspaces(&self) -> Result<Vec<Workspace>, String> {
        let mut statement = self
            .conn
            .prepare("SELECT id,root,name,commands FROM workspaces ORDER BY created_at DESC,id")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok(Workspace {
                    id: row.get(0)?,
                    root: row.get(1)?,
                    name: row.get(2)?,
                    commands: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }

    pub fn register_workspace(&self, root: &str, name: &str) -> Result<Workspace, String> {
        self.conn.execute("INSERT INTO workspaces(id,root,name,commands,created_at) VALUES(?1,?2,?3,0,?4) ON CONFLICT(root) DO NOTHING",
            rusqlite::params![uuid::Uuid::new_v4().to_string(),root,name,crate::now_ms()]).map_err(|e| e.to_string())?;
        self.workspaces()?
            .into_iter()
            .find(|workspace| workspace.root == root)
            .ok_or("Cannot register workspace".into())
    }

    pub fn session_workspace(&self, session: &str) -> Result<Option<Workspace>, String> {
        self.conn.query_row("SELECT w.id,w.root,w.name,w.commands FROM workspaces w JOIN (SELECT session_id,workspace_id FROM session_workspaces UNION ALL SELECT id,workspace_id FROM conversation_drafts) s ON s.workspace_id=w.id WHERE s.session_id=?1",[session],
            |row| Ok(Workspace {id:row.get(0)?,root:row.get(1)?,name:row.get(2)?,commands:row.get(3)?})).optional().map_err(|e| e.to_string())
    }

    pub fn bind_workspace(&self, session: &str, workspace: Option<&str>) -> Result<(), String> {
        let exists: bool = self
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)",
                [session],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let draft = self.active_draft(session)?.is_some();
        if !exists && !draft {
            return Err("Conversation does not exist".into());
        }
        if draft {
            self.conn.execute("UPDATE conversation_drafts SET workspace_id=?2 WHERE id=?1", rusqlite::params![session,workspace]).map_err(|e| e.to_string())?;
            return Ok(());
        }
        if let Some(workspace) = workspace {
            let exists: bool = self
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)",
                    [workspace],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Err("Workspace does not exist".into());
            }
            self.conn.execute("INSERT INTO session_workspaces(session_id,workspace_id) VALUES(?1,?2) ON CONFLICT(session_id) DO UPDATE SET workspace_id=excluded.workspace_id",
                rusqlite::params![session,workspace]).map_err(|e| e.to_string())?;
        } else {
            self.conn
                .execute(
                    "DELETE FROM session_workspaces WHERE session_id=?1",
                    [session],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn create_conversation(&self, workspace: Option<&str>) -> Result<String, String> {
        let transaction = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let id = uuid::Uuid::new_v4().to_string();
        transaction
            .execute(
                "INSERT INTO sessions(id,title,created_at) VALUES(?1,'',?2)",
                rusqlite::params![id, crate::now_ms()],
            )
            .map_err(|e| e.to_string())?;
        self.bind_workspace(&id, workspace)?;
        self.set("activeSessionId", &id)?;
        transaction.commit().map_err(|e| e.to_string())?;
        Ok(id)
    }
}

impl AppState {
    pub fn workspace(&self, session: &str) -> Result<Value, String> {
        uuid::Uuid::parse_str(session).map_err(|_| "Invalid conversation ID")?;
        let store = self.store.lock().unwrap();
        let exists: bool = store
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND id NOT IN (SELECT session_id FROM archived_sessions) UNION ALL SELECT 1 FROM conversation_drafts WHERE id=?1)",
                [session],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("Conversation does not exist".into());
        }
        serde_json::to_value(store.session_workspace(session)?).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn choose_workspace(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: Option<String>,
) -> Result<Value, String> {
    // Use a callback dialog: never block the main event loop or hold task admission while the user chooses.
    if let Some(session) = &session_id {
        state.workspace(session)?;
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Open project / 打开项目")
        .pick_folder(move |file| {
            let _ = sender.send(file);
        });
    let Some(file) = receiver.await.map_err(|_| "Folder picker closed")? else {
        return Ok(Value::Null);
    };
    let path = file.into_path().map_err(|_| "Choose a local folder")?;
    let path = std::fs::canonicalize(path).map_err(|_| "Cannot access this folder")?;
    if !path.is_dir() {
        return Err("Choose a project folder".into());
    }
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Stop the current task before changing workspace".into());
    }
    Runtime::ensure(&state, &app).await?;
    let workspace = state
        .runtime
        .request("workspace_inspect", json!({"root":path}))
        .await?;
    let store = state.store.lock().unwrap();
    let workspace = store.register_workspace(
        workspace["root"].as_str().ok_or("Invalid workspace root")?,
        workspace["name"].as_str().ok_or("Invalid workspace name")?,
    )?;
    if let Some(session) = &session_id {
        store.bind_workspace(session, Some(&workspace.id))?;
    }
    drop(store);
    let _ = app.emit("host-changed", ());
    Ok(json!(workspace))
}

#[tauri::command]
pub async fn configure_workspace(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    commands: bool,
    close: Option<bool>,
) -> Result<(), String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Stop the current task before changing workspace".into());
    }
    let workspace = state.workspace(&session_id)?;
    if workspace.is_null() {
        return Err("Open a project folder first".into());
    }
    let store = state.store.lock().unwrap();
    if close.unwrap_or(false) {
        store.bind_workspace(&session_id, None)?;
    } else {
        store
            .conn
            .execute(
                "UPDATE workspaces SET commands=?1 WHERE id=?2",
                rusqlite::params![
                    commands,
                    workspace["id"].as_str().ok_or("Workspace does not exist")?
                ],
            )
            .map_err(|e| e.to_string())?;
    }
    drop(store);
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn select_workspace(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    workspace_id: Option<String>,
) -> Result<(), String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Stop the current task before changing workspace".into());
    }
    state
        .store
        .lock()
        .unwrap()
        .bind_workspace(&session_id, workspace_id.as_deref())?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn workspace_action(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    action: String,
    mut args: Value,
) -> Result<Value, String> {
    if !matches!(
        action.as_str(),
        "workspace_files"
            | "workspace_index"
            | "workspace_read"
            | "workspace_save"
            | "workspace_git"
    ) {
        return Err("Unknown workspace action".into());
    }
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if action == "workspace_save" && state.is_busy() {
        return Err("Wait for the current task before saving".into());
    }
    let workspace = state.workspace(&session_id)?;
    if workspace.is_null() {
        return Err("Open a project folder first".into());
    }
    if !args.is_object() {
        return Err("Invalid workspace arguments".into());
    }
    // Browser input can never select an arbitrary root; it comes exclusively from the native folder picker.
    args["root"] = workspace["root"].clone();
    Runtime::ensure(&state, &app).await?;
    state.runtime.request(&action, args).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_groups_keep_conversations_and_reject_unknown_ids_atomically() {
        let root = std::env::temp_dir().join(format!("dlow-groups-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("companion.sqlite");
        let store = Store::open(&path).unwrap();
        let first = store
            .register_workspace("/fixture/project", "project")
            .unwrap();
        let same = store
            .register_workspace("/fixture/project", "renamed")
            .unwrap();
        assert_eq!(first.id, same.id);
        let a = store.create_conversation(Some(&first.id)).unwrap();
        let b = store.create_conversation(Some(&first.id)).unwrap();
        let general = store.create_conversation(None).unwrap();
        assert_eq!(store.session_workspace(&a).unwrap().unwrap().id, first.id);
        assert_eq!(store.session_workspace(&b).unwrap().unwrap().id, first.id);
        store.bind_workspace(&a, None).unwrap();
        assert!(store.session_workspace(&a).unwrap().is_none());
        assert_eq!(store.session_workspace(&b).unwrap().unwrap().id, first.id);
        assert!(store.create_conversation(Some("unknown-project")).is_err());
        assert_eq!(store.get("activeSessionId").unwrap().unwrap(), general);
        let count: i64 = store
            .conn
            .query_row("SELECT count(*) FROM sessions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 3);
        drop(store);
        let restarted = Store::open(&path).unwrap();
        assert_eq!(restarted.workspaces().unwrap().len(), 1);
        assert_eq!(
            restarted.session_workspace(&b).unwrap().unwrap().id,
            first.id
        );
        drop(restarted);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_bindings_merge_without_losing_conversations_or_escalating_commands() {
        let root =
            std::env::temp_dir().join(format!("dlow-groups-migration-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("companion.sqlite");
        let store = Store::open(&path).unwrap();
        let a = store.create_conversation(None).unwrap();
        let b = store.create_conversation(None).unwrap();
        for (id, commands) in [(&a, true), (&b, false)] {
            store
                .set(
                    &format!("workspace:{id}"),
                    &json!({"root":"/fixture/shared","name":"shared","commands":commands})
                        .to_string(),
                )
                .unwrap();
        }
        store
            .conn
            .execute(
                "DELETE FROM settings WHERE key='workspace_catalog_version'",
                [],
            )
            .unwrap();
        drop(store);
        let migrated = Store::open(&path).unwrap();
        let workspaces = migrated.workspaces().unwrap();
        assert_eq!(workspaces.len(), 1);
        assert!(!workspaces[0].commands);
        assert_eq!(
            migrated.session_workspace(&a).unwrap().unwrap().id,
            workspaces[0].id
        );
        assert_eq!(
            migrated.session_workspace(&b).unwrap().unwrap().id,
            workspaces[0].id
        );
        migrated.migrate_workspaces().unwrap();
        assert_eq!(migrated.workspaces().unwrap().len(), 1);
        drop(migrated);
        std::fs::remove_dir_all(root).unwrap();
    }
}
