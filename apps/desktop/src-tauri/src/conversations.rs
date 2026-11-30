use crate::{store::Store, AppState};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

/// Reversible file moves keep a failed database deletion from destroying its history.
struct DeletionFiles { moves: Vec<(std::path::PathBuf, std::path::PathBuf)>, committed: bool }
impl DeletionFiles {
    fn stage(&mut self, path: std::path::PathBuf) -> Result<(), String> {
        if !path.try_exists().map_err(|e| e.to_string())? { return Ok(()); }
        let destination = path.with_file_name(format!(".deleted-{}", Uuid::new_v4()));
        std::fs::rename(&path, &destination).map_err(|_| "Cannot delete a conversation file; close it and retry")?;
        self.moves.push((path,destination));
        Ok(())
    }
}
impl Drop for DeletionFiles {
    fn drop(&mut self) {
        for (original, staged) in self.moves.iter().rev() {
            if self.committed { let _ = std::fs::remove_file(staged); }
            else { let _ = std::fs::rename(staged,original); }
        }
    }
}

impl Store {
    pub fn migrate_drafts(&self) -> Result<(), String> {
        self.conn.execute_batch("CREATE TABLE IF NOT EXISTS conversation_drafts (
            id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
            created_at INTEGER NOT NULL
        );").map_err(|e| e.to_string())
    }

    pub fn conversation_exists(&self, id: &str) -> Result<bool, String> {
        self.conn.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 UNION ALL SELECT 1 FROM conversation_drafts WHERE id=?1)", [id], |r| r.get(0)).map_err(|e| e.to_string())
    }

    pub fn begin_draft(&self, workspace: Option<&str>) -> Result<String, String> {
        if let Some(id) = workspace {
            if !self.workspaces()?.iter().any(|w| w.id == id) { return Err("Workspace does not exist".into()); }
        }
        // Reuse an unfinished draft for this project, including its attachment ownership.
        let id: Option<String> = self.conn.query_row("SELECT id FROM conversation_drafts WHERE workspace_id IS ?1 ORDER BY created_at DESC LIMIT 1", [workspace], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
        let id = match id {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4().to_string();
                self.conn.execute("INSERT INTO conversation_drafts(id,workspace_id,created_at) VALUES(?1,?2,?3)", params![id,workspace,crate::now_ms()]).map_err(|e| e.to_string())?;
                id
            }
        };
        self.set("activeSessionId", &id)?;
        Ok(id)
    }

    pub fn active_draft(&self, id: &str) -> Result<Option<Value>, String> {
        self.conn.query_row("SELECT created_at FROM conversation_drafts WHERE id=?1",[id], |r| {
            let time: i64 = r.get(0)?;
            Ok(json!({"id":id,"isDraft":true,"title":"","createdAt":time,"updatedAt":time,"messages":[]}))
        }).optional().map_err(|e| e.to_string())
    }

    // Called only after message, credentials, permissions and attachments have been validated.
    pub fn materialize_draft(&self, id: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO sessions(id,title,created_at) SELECT id,'',created_at FROM conversation_drafts WHERE id=?1",[id]).map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO session_workspaces(session_id,workspace_id) SELECT id,workspace_id FROM conversation_drafts WHERE id=?1 AND workspace_id IS NOT NULL",[id]).map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM conversation_drafts WHERE id=?1",[id]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn select_remaining_conversation(&self, previous: &str) -> Result<(), String> {
        if self.get("activeSessionId")?.as_deref() != Some(previous) { return Ok(()); }
        let replacement: Option<String> = self.conn.query_row("SELECT id FROM sessions WHERE id NOT IN (SELECT session_id FROM archived_sessions) ORDER BY created_at DESC,id LIMIT 1",[], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
        if let Some(id) = replacement { self.set("activeSessionId", &id) } else { self.begin_draft(None).map(|_| ()) }
    }

    pub fn remove_workspace(&self, id: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM session_workspaces WHERE workspace_id=?1",[id]).map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM workspaces WHERE id=?1",[id]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn remove_workspace(app: AppHandle, state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    Uuid::parse_str(&id).map_err(|_| "Invalid workspace ID")?;
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() { return Err("Stop the current task before removing a workspace".into()); }
    state.store.lock().unwrap().remove_workspace(&id)?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn delete_session(app: AppHandle, state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    Uuid::parse_str(&id).map_err(|_| "Invalid conversation ID")?;
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.run.lock().unwrap().as_ref().is_some_and(|run| run.session_id == id && matches!(run.status.as_str(), "running" | "starting")) {
        return Err("Stop this conversation's task before deleting it".into());
    }
    // Remove only app-owned copies. Exported documents and workspace files are never touched.
    let store = state.store.lock().unwrap();
    let assets: Vec<(String,String)> = store.conn.prepare("SELECT id,path FROM assets WHERE session_id=?1").map_err(|e| e.to_string())?.query_map([&id], |r| Ok((r.get(0)?,r.get(1)?))).map_err(|e| e.to_string())?.collect::<Result<_,_>>().map_err(|e| e.to_string())?;
    let mut files = DeletionFiles { moves:Vec::new(), committed:false };
    for (asset, saved_path) in assets {
        Uuid::parse_str(&asset).map_err(|_| "Invalid stored file ID")?;
        if !std::path::Path::new(&saved_path).try_exists().map_err(|e| e.to_string())? { continue; }
        let path = state.vault.path(&store, &asset)?;
        files.stage(path)?;
    }
    let path = state.data_dir.join("sessions").join(format!("{id}.json"));
    files.stage(path)?;
    let tx = store.conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM assets WHERE session_id=?1",[&id]).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM runs WHERE session_id=?1",[&id]).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM sessions WHERE id=?1",[&id]).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM conversation_drafts WHERE id=?1",[&id]).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM settings WHERE key=?1",[format!("workspace:{id}")]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    files.committed = true;
    store.select_remaining_conversation(&id)?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_deletion_restores_staged_files_and_success_removes_them() {
        let file = std::env::temp_dir().join(format!("dlow-delete-{}", Uuid::new_v4()));
        std::fs::write(&file,"history").unwrap();
        { let mut deletion = DeletionFiles { moves:vec![], committed:false }; deletion.stage(file.clone()).unwrap(); assert!(!file.exists()); }
        assert_eq!(std::fs::read_to_string(&file).unwrap(),"history");
        { let mut deletion = DeletionFiles { moves:vec![], committed:false }; deletion.stage(file.clone()).unwrap(); deletion.committed=true; }
        assert!(!file.exists());
    }
    #[test]
    fn drafts_materialize_once_and_workspace_removal_preserves_conversations_and_files() {
        let store = Store::open(std::path::Path::new(":memory:")).unwrap();
        let root = std::env::temp_dir().join(format!("dlow-project-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("retained.txt"), "keep").unwrap();
        let workspace = store.register_workspace(root.to_str().unwrap(), "project").unwrap();
        let id = store.begin_draft(Some(&workspace.id)).unwrap();
        assert_eq!(store.begin_draft(Some(&workspace.id)).unwrap(), id);
        assert_eq!(store.conn.query_row::<i64,_,_>("SELECT COUNT(*) FROM sessions",[],|r| r.get(0)).unwrap(),0);
        assert!(store.active_draft(&id).unwrap().is_some());
        assert_eq!(store.session_workspace(&id).unwrap().unwrap().id,workspace.id);
        store.materialize_draft(&id).unwrap();
        store.materialize_draft(&id).unwrap();
        assert!(store.active_draft(&id).unwrap().is_none());
        assert_eq!(store.conn.query_row::<i64,_,_>("SELECT COUNT(*) FROM sessions",[],|r| r.get(0)).unwrap(),1);
        store.remove_workspace(&workspace.id).unwrap();
        assert!(store.workspaces().unwrap().is_empty());
        assert!(store.session_workspace(&id).unwrap().is_none());
        assert!(store.conversation_exists(&id).unwrap());
        assert_eq!(std::fs::read_to_string(root.join("retained.txt")).unwrap(),"keep");
        std::fs::remove_file(root.join("retained.txt")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
