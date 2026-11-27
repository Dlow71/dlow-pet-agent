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
use tokio::{io::AsyncWriteExt, process::Command, sync::oneshot};
use uuid::Uuid;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: String,
    pub run_id: String,
    pub capability: String,
    pub summary: String,
    pub created_at: i64,
}
pub struct PendingApproval {
    pub public: Approval,
    pub scope: String,
    pub sender: oneshot::Sender<bool>,
}

impl AppState {
    fn require_capability(&self, name: &str) -> Result<(), String> {
        if !matches!(name, "office" | "browser") {
            return Err("Unknown capability".into());
        }
        if self.settings()?["capabilities"][name] != true {
            return Err(format!("Enable the {name} capability in Settings first"));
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
                let access = if args["access"] == "read" {
                    "read"
                } else {
                    "write"
                };
                let detail = args["summary"].as_str().unwrap_or("Browser action");
                self.approval(app,&run_id,"browser",&format!("{access}:{origin}"),format!("{}\n{}\n{}",if access=="read"{"允许本任务访问并读取此站点 / Allow this task to visit and read this site"}else{"允许本任务在此站点填写和点击，包括提交表单 / Allow this task to fill and click on this site, including form submissions"},origin,detail)).await?;
                self.task_identity(request)?;
                Ok(json!({"allowed":true}))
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
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)",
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
            &["txt", "md", "csv", "json", "docx", "xlsx", "pptx"],
        )
        .blocking_pick_files()
        .unwrap_or_default();
    if files.len() > 4 {
        return Err("Select at most four files per import".into());
    }
    let mut imported = Vec::new();
    for file in files {
        let path = file.into_path().map_err(|_| "Choose a local file")?;
        let mut asset = state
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
