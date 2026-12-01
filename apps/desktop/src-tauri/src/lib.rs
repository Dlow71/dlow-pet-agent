pub mod account;
mod access;
pub mod assets;
mod capabilities;
mod computer;
mod context_usage;
mod credentials;
mod conversations;
mod terminal;
mod model_providers;
mod runtime;
mod platform;
mod skills;
pub mod store;
mod updates;
mod web;
mod embedded_browser;
mod side_chat;
mod workspace;
use credentials::ModelCredentials;

use account::{
    account_connect, account_login, account_logout, account_refresh, account_verify,
    provider_usage, AccountState,
};
use assets::FileVault;
use capabilities::{
    choose_files, export_asset, open_asset, preview_asset, resolve_approval, upload_asset,
    PendingApproval,
};
use runtime::Runtime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use store::{Reminder, Store};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;
use web::get_transcript;
use workspace::{choose_workspace, configure_workspace, workspace_action};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSnapshot {
    id: String,
    session_id: String,
    status: String,
    error: Option<String>,
}

pub struct AppState {
    store: Mutex<Store>,
    updates: updates::Updates,
    updating: AtomicBool,
    app_version: String,
    runtime: Runtime,
    browser: embedded_browser::Browser,
    side_chat: Mutex<Option<(String,bool)>>,
    terminals: Arc<terminal::Terminals>,
    computer: Arc<computer::ComputerService>,
    data_dir: PathBuf,
    run: Mutex<Option<RunSnapshot>>,
    reminder_changed: tokio::sync::Notify,
    has_key: AtomicBool,
    credentials: ModelCredentials,
    admission: tokio::sync::Mutex<()>,
    vault: FileVault,
    approvals: Mutex<HashMap<String, PendingApproval>>,
    decisions: Mutex<HashMap<String, bool>>,
    account: AccountState,
}

impl AppState {
    fn ensure_not_updating(&self) -> Result<(), String> {
        if self.updating.load(Ordering::SeqCst) {
            Err("The application is restarting to install an update.".into())
        } else {
            Ok(())
        }
    }

    fn is_busy(&self) -> bool {
        self.side_chat.lock().unwrap().as_ref().is_some_and(|(_,running)|*running) || self.run
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|run| matches!(run.status.as_str(), "running" | "starting"))
    }

    fn settings(&self) -> Result<Value, String> {
        let mut settings=self.store.lock().unwrap().get("settings")?
            .map(|value|serde_json::from_str::<Value>(&value)).transpose().map_err(|e|e.to_string())?
            .unwrap_or(json!({"provider":{"baseUrl":"https://www.dlowapi.me/v1","model":"gpt-6.1-sol","hasApiKey":false},"petSize":160,"reducedMotion":false,"language":"zh","activeSkin":"dlow.white-bear"}));
        settings["provider"]["hasApiKey"] = json!(self.has_key.load(Ordering::Relaxed));
        if !settings["capabilities"].is_object() {
            settings["capabilities"] = json!({"office":true,"browser":true});
        }
        for name in ["office", "browser", "local"] {
            if !settings["capabilities"][name].is_boolean() {
                settings["capabilities"][name] = json!(true);
            }
        }
        if !settings["capabilities"]["computer"].is_boolean() {
            settings["capabilities"]["computer"] = json!(false);
        }
        let defaults = json!({"api":"openai-completions","maxTokens":8192,"contextWindow":131072,"reasoning":"off","vision":false,"autoCompact":true,"maxTokensField":"max_tokens","keyStorage":"system"});
        for (key, value) in defaults.as_object().unwrap() {
            if settings["provider"][key].is_null() {
                settings["provider"][key] = value.clone();
            }
        }
        model_providers::migrate(&mut settings);
        access::normalize(&mut settings, &Value::Null)?;
        Ok(settings)
    }

    fn snapshot(&self) -> Result<Value, String> {
        let settings = self.settings()?;
        let (reminders, active_id, indices, archived_sessions) = {
            let store = self.store.lock().unwrap();
            let reminders = store.reminders()?;
            let active_id = store.get("activeSessionId")?.unwrap_or_default();
            let mut query = store
                .conn
                .prepare(
                    "SELECT id,title,created_at FROM sessions WHERE id NOT IN (SELECT session_id FROM archived_sessions) ORDER BY (id=?1) DESC,created_at DESC LIMIT 100",
                )
                .map_err(|e| e.to_string())?;
            let indices = query
                .query_map([&active_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            (
                reminders,
                active_id,
                indices,
                store.archived_conversations()?,
            )
        };
        let mut sessions = Vec::new();
        for (id, title, created_at) in indices {
            let path = self.data_dir.join("sessions").join(format!("{id}.json"));
            // Read-only projection: only the runtime writes its own transcript documents.
            let session = match std::fs::read_to_string(path) {
                Ok(text) => {
                    let value: Value = serde_json::from_str(&text).map_err(|_| {
                        "A conversation file is damaged; it has been preserved for recovery"
                    })?;
                    json!({"id":id,"title":value["title"],"createdAt":value["createdAt"],"updatedAt":value["updatedAt"],"messages":value["messages"],"usedSkills":value["usedSkills"],"contextUsage":context_usage::project(&value, &settings["provider"])})
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    json!({"id":id,"title":title,"createdAt":created_at,"updatedAt":created_at,"messages":[]})
                }
                Err(_) => return Err("Cannot read conversation history".into()),
            };
            let mut session = session;
            session["workspace"] =
                serde_json::to_value(self.store.lock().unwrap().session_workspace(&id)?)
                    .map_err(|e| e.to_string())?;
            sessions.push(session);
        }
        let draft = self.store.lock().unwrap().active_draft(&active_id)?;
        if let Some(mut draft) = draft {
            draft["workspace"] = serde_json::to_value(self.store.lock().unwrap().session_workspace(&active_id)?).map_err(|e| e.to_string())?;
            sessions.insert(0, draft);
        }
        let run = self.run.lock().unwrap().clone();
        let runtime = self.runtime.status.lock().unwrap().clone();
        let assets = self.vault.list(&self.store.lock().unwrap())?;
        let approvals: Vec<_> = self
            .approvals
            .lock()
            .unwrap()
            .values()
            .map(|pending| pending.public.clone())
            .collect();
        Ok(
            json!({"appVersion":self.app_version,"skills":skills::catalog(&self.store.lock().unwrap())?,"settings":settings,"reminders":reminders,"sessions":sessions,"archivedSessions":archived_sessions,"workspaces":self.store.lock().unwrap().workspaces()?,"activeSessionId":active_id,
            "runtime":runtime,"run":run,"assets":assets,"approvals":approvals,"account":self.account.view.lock().unwrap().clone()}),
        )
    }
}

#[tauri::command]
fn get_snapshot(state: State<Arc<AppState>>) -> Result<Value, String> {
    state.snapshot()
}

#[tauri::command]
fn create_reminder(
    app: AppHandle,
    state: State<Arc<AppState>>,
    title: String,
    due_at: i64,
    operation_id: String,
) -> Result<Reminder, String> {
    let result =
        state
            .store
            .lock()
            .unwrap()
            .create_reminder(&title, due_at, &operation_id, now_ms())?;
    state.reminder_changed.notify_one();
    let _ = app.emit("host-changed", ());
    Ok(result)
}

#[tauri::command]
fn update_reminder(
    app: AppHandle,
    state: State<Arc<AppState>>,
    id: String,
    revision: i64,
    action: String,
) -> Result<(), String> {
    state
        .store
        .lock()
        .unwrap()
        .update_reminder(&id, revision, &action, now_ms())?;
    state.reminder_changed.notify_one();
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
async fn save_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mut settings: Value,
    api_key: Option<String>,
    credential_provider_id: Option<String>,
    api_keys: Option<HashMap<String, String>>,
) -> Result<(), String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Wait for the current task before changing model settings".into());
    }
    let base = settings["provider"]["baseUrl"]
        .as_str()
        .ok_or("Model base URL is required")?
        .trim()
        .trim_end_matches('/');
    let parsed = reqwest::Url::parse(base).map_err(|_| "Invalid model base URL")?;
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && local) {
        return Err("Use HTTPS, or HTTP for a local model service".into());
    }
    if parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Model URL must not contain credentials, a query, or a fragment".into());
    }
    if settings["provider"]["model"]
        .as_str()
        .is_none_or(|s| s.trim().is_empty() || s.len() > 200)
    {
        return Err("Model ID is required".into());
    }
    let pet_size = settings["petSize"]
        .as_i64()
        .filter(|n| (100..=200).contains(n))
        .ok_or("Pet size must be between 100 and 200")?;
    let language = settings["language"]
        .as_str()
        .filter(|s| matches!(*s, "zh" | "en"))
        .ok_or("Unsupported language")?
        .to_owned();
    let normalized = if parsed.path().is_empty() || parsed.path() == "/" {
        format!("{base}/v1")
    } else {
        base.to_owned()
    };
    let api = settings["provider"]["api"]
        .as_str()
        .unwrap_or("openai-completions");
    if !matches!(api, "openai-completions" | "openai-responses" | "anthropic-messages") {
        return Err("Unsupported model API".into());
    }
    let max_tokens = settings["provider"]["maxTokens"].as_u64().unwrap_or(8192);
    let context_window = settings["provider"]["contextWindow"]
        .as_u64()
        .unwrap_or(131072);
    if !(256..=65536).contains(&max_tokens)
        || !(4096..=2000000).contains(&context_window)
        || max_tokens > context_window
    {
        return Err("Invalid model context or output token limit".into());
    }
    let reasoning = settings["provider"]["reasoning"].as_str().unwrap_or("off");
    if !matches!(
        reasoning,
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    ) {
        return Err("Invalid reasoning level".into());
    }
    if let Some(temperature) = settings["provider"]
        .get("temperature")
        .filter(|value| !value.is_null())
    {
        if temperature
            .as_f64()
            .is_none_or(|value| !(0.0..=2.0).contains(&value))
        {
            return Err("Temperature must be between 0 and 2".into());
        }
    }
    settings["provider"]["baseUrl"] = json!(normalized);
    settings["petSize"] = json!(pet_size);
    settings["language"] = json!(language);
    settings["activeSkin"] = json!("dlow.white-bear");
    let previous = state.settings()?;
    access::preserve_mode(&mut settings, &previous)?;
    model_providers::normalize(&mut settings, &previous)?;
    let active_id = settings["provider"]["providerId"].as_str().unwrap_or("legacy").to_owned();
    let credential_id = credential_provider_id.as_deref().unwrap_or(&active_id);
    let key = api_key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty());
    let mut keys = api_keys.unwrap_or_default();
    keys.retain(|_, value| !value.trim().is_empty());
    for value in keys.values_mut() { *value = value.trim().to_owned(); }
    if let Some(key) = key { keys.insert(credential_id.to_owned(), key.to_owned()); }
    if !settings["modelProviders"].as_array().unwrap().iter().any(|p| p["id"] == credential_id) {
        return Err("Provider does not exist".into());
    }
    if keys.len() > 50 || keys.values().any(|key| key.len() > 8192) { return Err("API key is too long".into()); }
    if keys.keys().any(|id| !settings["modelProviders"].as_array().unwrap().iter().any(|p| p["id"] == *id)) { return Err("Provider does not exist".into()); }
    // Check all metadata before writing any credential. Each profile owns a separate key slot.
    for p in settings["modelProviders"].as_array().unwrap() {
        let old = previous["modelProviders"].as_array().unwrap().iter().find(|old| old["id"] == p["id"]);
        if !keys.contains_key(p["id"].as_str().unwrap()) && old.is_some_and(|old| old["hasApiKey"] == true && old["keyStorage"] != p["keyStorage"]) {
            return Err("Re-enter your API key to change storage. Existing keys are not copied automatically.".into());
        }
    }
    for p in settings["modelProviders"].as_array_mut().unwrap() {
        let id = p["id"].as_str().unwrap().to_owned();
        let base = p["baseUrl"].as_str().unwrap();
        let mode = p["keyStorage"].as_str().unwrap();
        let supplied = keys.get(&id).map(String::as_str);
        if let Some(key) = supplied { state.credentials.save_scoped(base, mode, key, Some(&id))?; }
        let old = previous["modelProviders"].as_array().unwrap().iter().find(|old| old["id"] == id);
        let known = supplied.is_some() || old.is_some_and(|old| old["hasApiKey"] == true && old["baseUrl"] == p["baseUrl"] && old["keyStorage"] == p["keyStorage"]);
        let configured = state.credentials.configured_scoped(base, mode, known, Some(&id))?;
        p["hasApiKey"] = json!(configured);
    }
    let active = settings["modelProviders"].as_array().unwrap().iter().find(|p| p["id"] == active_id).unwrap();
    let mode = active["keyStorage"].clone();
    state.has_key.store(active["hasApiKey"] == true, Ordering::Relaxed);
    settings["provider"]["hasApiKey"] = json!(state.has_key.load(Ordering::Relaxed));
    let stored = json!({
        "accessMode":settings["accessMode"],
        "modelProviders":settings["modelProviders"],
        "provider":{"providerId":active_id,"providerName":settings["provider"]["providerName"],"enabled":settings["provider"]["enabled"],"reasoningLevels":settings["provider"]["reasoningLevels"],"baseUrl":settings["provider"]["baseUrl"],"model":settings["provider"]["model"],"hasApiKey":state.has_key.load(Ordering::Relaxed),"keyStorage":mode,
          "api":settings["provider"]["api"].as_str().unwrap_or("openai-completions"),"maxTokens":max_tokens,"contextWindow":context_window,
          "reasoning":settings["provider"]["reasoning"].as_str().unwrap_or("off"),"temperature":settings["provider"]["temperature"],"vision":settings["provider"]["vision"].as_bool().unwrap_or(false),"autoCompact":settings["provider"]["autoCompact"].as_bool().unwrap_or(true),
          "maxTokensField":if settings["provider"]["maxTokensField"]=="max_completion_tokens" {"max_completion_tokens"}else{"max_tokens"}},
        "petSize":pet_size,"language":settings["language"],"activeSkin":"dlow.white-bear",
        "reducedMotion":settings["reducedMotion"].as_bool().unwrap_or(false),
        "capabilities":{"office":settings["capabilities"]["office"].as_bool().unwrap_or(true),"browser":settings["capabilities"]["browser"].as_bool().unwrap_or(true),"computer":settings["capabilities"]["computer"].as_bool().unwrap_or(false),"local":settings["capabilities"]["local"].as_bool().unwrap_or(true),"subagents":settings["capabilities"]["subagents"].as_bool().unwrap_or(true)}
    });
    state
        .store
        .lock()
        .unwrap()
        .set("settings", &stored.to_string())?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
fn create_session(
    app: AppHandle,
    state: State<Arc<AppState>>,
    workspace_id: Option<String>,
) -> Result<String, String> {
    let id = state
        .store
        .lock()
        .unwrap()
        .begin_draft(workspace_id.as_deref())?;
    let _ = app.emit("host-changed", ());
    Ok(id)
}

#[tauri::command]
fn select_session(app: AppHandle, state: State<Arc<AppState>>, id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    let exists: bool = store
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND id NOT IN (SELECT session_id FROM archived_sessions))",
            [&id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("Conversation does not exist".into());
    }
    store.set("activeSessionId", &id)?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
async fn set_session_archived(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
    archived: bool,
) -> Result<(), String> {
    Uuid::parse_str(&id).map_err(|_| "Invalid conversation ID")?;
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.run.lock().unwrap().as_ref().is_some_and(|run| {
        run.session_id == id && matches!(run.status.as_str(), "running" | "starting")
    }) {
        return Err("Stop this conversation's task before archiving it".into());
    }
    let path = state.data_dir.join("sessions").join(format!("{id}.json"));
    let title = match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<Value>(&text)
            .map_err(|_| "A conversation file is damaged; it has been preserved for recovery")?
            ["title"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(_) => return Err("Cannot read conversation history".into()),
    };
    state
        .store
        .lock()
        .unwrap()
        .set_conversation_archived(&id, archived, &title)?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
async fn send_message(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    message: String,
    request_id: String,
    attachment_ids: Option<Vec<String>>,
) -> Result<RunSnapshot, String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if message.trim().is_empty() || message.chars().count() > 16_000 {
        return Err("Message must contain 1–16000 characters".into());
    }
    Uuid::parse_str(&request_id).map_err(|_| "Invalid request ID")?;
    Uuid::parse_str(&session_id).map_err(|_| "Invalid session ID")?;
    let settings = state.settings()?;
    let workspace = state.workspace(&session_id)?;
    if let Some(current) = state.run.lock().unwrap().as_ref() {
        if current.id == request_id {
            return Ok(current.clone());
        }
        if matches!(current.status.as_str(), "running" | "starting") {
            return Err("Another task is running. Wait or stop it first.".into());
        }
    }
    skills::refresh(&app, &state, &workspace).await?;
    let execution = skills::execution_context(&app, &state, &workspace)?;
    if settings["provider"]["enabled"] == false { return Err("Enable this provider in model settings first".into()); }
    let api_key = state.credentials.load_provider(&settings["provider"])?;
    let ids = attachment_ids.unwrap_or_default();
    if ids.len() > 4 {
        return Err("Attach at most four files to a message".into());
    }
    let attachments: Vec<_> = {
        let store = state.store.lock().unwrap();
        ids.iter()
            .map(|id| {
                state
                    .vault
                    .read(&store, id, &session_id)
                    .map(|(asset, _)| asset)
            })
            .collect::<Result<_, _>>()?
    };
    if attachments
        .iter()
        .any(|asset| asset.image_mime_type().is_some())
        && settings["provider"]["vision"].as_bool() != Some(true)
    {
        return Err(
            "Enable image input for a vision-capable model in Settings before sending images"
                .into(),
        );
    }
    let skill_bindings;
    {
        let mut run = state.run.lock().unwrap();
        if let Some(current) = run.as_ref() {
            if current.id == request_id {
                return Ok(current.clone());
            }
            if matches!(current.status.as_str(), "running" | "starting") {
                return Err("Another task is running. Wait or stop it first.".into());
            }
        }
        let store = state.store.lock().unwrap();
        let exists: bool = store
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 UNION ALL SELECT 1 FROM conversation_drafts WHERE id=?1)",
                [&session_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("Conversation does not exist".into());
        }
        let prior: Option<(String, Option<String>)> = store
            .conn
            .query_row(
                "SELECT status,error FROM runs WHERE id=?1",
                [&request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if let Some((status, error)) = prior {
            return Ok(RunSnapshot {
                id: request_id,
                session_id,
                status,
                error,
            });
        }
        skill_bindings = skills::bindings(&store, &settings, &workspace)?;
        if let Some(command) = message.trim().strip_prefix("/skill:") {
            let name = command.split_whitespace().next().unwrap_or("");
            if !skill_bindings
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["name"] == name))
            {
                return Err("Skill is unavailable or disabled".into());
            }
        }
        store.materialize_draft(&session_id)?;
        store
            .conn
            .execute(
                "INSERT INTO runs(id,session_id,status) VALUES(?1,?2,'starting')",
                rusqlite::params![request_id, session_id],
            )
            .map_err(|e| e.to_string())?;
        *run = Some(RunSnapshot {
            id: request_id.clone(),
            session_id: session_id.clone(),
            status: "starting".into(),
            error: None,
        });
    }
    state.computer.begin(&request_id);
    let _ = app.emit("host-changed", ());
    let result=async {
        Runtime::ensure(&state,&app).await?;
        state.runtime.request("submit",json!({"sessionId":session_id,"message":message.trim(),"requestId":request_id,
            "skills":skill_bindings,"execution":execution,"accessMode":settings["accessMode"],"language":settings["language"],"apiKey":api_key,"baseUrl":settings["provider"]["baseUrl"],"model":settings["provider"]["model"],"provider":settings["provider"],"workspace":workspace,"capabilities":settings["capabilities"],"attachments":attachments})).await?;
        Ok::<(),String>(())
    }.await;
    if result.is_err() {
        state.computer.revoke(&request_id);
        state.end_task_permissions(&request_id);
        state.computer.stop().await;
    }
    let mut current = state.run.lock().unwrap();
    let run = current.as_mut().ok_or("Task state is unavailable")?;
    match result {
        Ok(()) => {
            // A very fast model may already have emitted its terminal event.
            if run.status == "starting" {
                run.status = "running".into();
                state.runtime.status.lock().unwrap().state = "busy".into();
            }
        }
        Err(error) => {
            run.status = "failed".into();
            run.error = Some(error.clone());
            let mut status = state.runtime.status.lock().unwrap();
            if status.state == "starting" {
                status.state = "failed".into();
                status.error = Some(error);
            }
        }
    }
    state
        .store
        .lock()
        .unwrap()
        .conn
        .execute(
            "UPDATE runs SET status=?2,error=?3 WHERE id=?1",
            rusqlite::params![run.id, run.status, run.error],
        )
        .map_err(|e| e.to_string())?;
    let _ = app.emit("host-changed", ());
    Ok(run.clone())
}

#[tauri::command]
async fn cancel_run(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    let run_id = state
        .run
        .lock()
        .unwrap()
        .as_ref()
        .map(|run| run.id.clone())
        .ok_or("No active task")?;
    state.computer.revoke(&run_id);
    state.end_task_permissions(&run_id);
    let result = state
        .runtime
        .request("cancel", json!({"runId":run_id}))
        .await;
    state.computer.stop().await;
    result?;
    Ok(())
}

#[tauri::command]
async fn stop_runtime(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    Runtime::stop(&state, &app).await
}

#[tauri::command]
async fn test_connection(state: State<'_, Arc<AppState>>, provider_id: Option<String>) -> Result<Value, String> {
    let settings = state.settings()?;
    let provider = if let Some(id) = provider_id {
        let p = settings["modelProviders"].as_array().unwrap().iter().find(|p| p["id"] == id).ok_or("Provider does not exist")?;
        let mut p = p.clone(); p["providerId"] = json!(id); p
    } else { settings["provider"].clone() };
    let key = state.credentials.load_provider(&provider)?;
    let base = provider["baseUrl"]
        .as_str()
        .ok_or("Missing base URL")?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let request = client.get(format!("{base}/models"));
    let request = if provider["api"] == "anthropic-messages" {
        request.header("x-api-key", key).header("anthropic-version", "2023-06-01")
    } else { request.bearer_auth(key) };
    let response = request
        .send()
        .await
        .map_err(|_| "Cannot connect to the model service")?;
    if !response.status().is_success() {
        return Err(format!(
            "Model service returned HTTP {}",
            response.status().as_u16()
        ));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|_| "Model service returned an invalid model list")?;
    let models = body["data"].as_array().ok_or("Model list is missing")?;
    let selected = settings["provider"]["model"].as_str().unwrap_or("");
    Ok(
        json!({"modelCount":models.len(),"selectedModelListed":models.iter().any(|model|model["id"]==selected),"models":models.iter().filter_map(|model|model["id"].as_str()).take(5000).collect::<Vec<_>>()}),
    )
}

#[tauri::command]
fn open_window(app: AppHandle, kind: String) -> Result<(), String> {
    if !matches!(kind.as_str(), "panel" | "workbench") {
        return Err("Unknown window".into());
    }
    if let Some(window) = app.get_window(&kind) {
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let panel = kind == "panel";
    WebviewWindowBuilder::new(
        &app,
        &kind,
        WebviewUrl::App(format!("index.html?view={kind}").into()),
    )
    .title(if panel {
        "DLOWAPI · 随手聊"
    } else {
        "DLOWAPI · 工作台"
    })
    .inner_size(
        if panel { 420.0 } else { 1180.0 },
        if panel { 620.0 } else { 800.0 },
    )
    .min_inner_size(if panel { 360.0 } else { 940.0 }, 520.0)
    .center()
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_pet_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("pet")
        .ok_or("Pet window is missing")?;
    if visible {
        window.show()
    } else {
        window.hide()
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_pet_passthrough(app: AppHandle, enabled: bool) -> Result<(), String> {
    app.get_webview_window("pet")
        .ok_or("Pet window is missing")?
        .set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())
}

fn save_pet_position(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("pet") {
        if let Ok(position) = window.outer_position() {
            let state = app.state::<Arc<AppState>>();
            let _ = state.store.lock().unwrap().set(
                "petPosition",
                &json!({"x":position.x,"y":position.y}).to_string(),
            );
        }
    }
}

#[tauri::command]
fn quit_app(app: AppHandle, state: State<Arc<AppState>>) -> Result<(), String> {
    if state.is_busy() {
        return Err("Stop the current task before quitting".into());
    }
    save_pet_position(&app);
    app.exit(0);
    Ok(())
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let data_dir = std::env::var_os("DLOW_PET_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or(app.path().app_data_dir()?);
    std::fs::create_dir_all(data_dir.join("sessions"))?;
    let store = Store::open(&data_dir.join("companion.sqlite")).map_err(std::io::Error::other)?;
    skills::seed(&store, &data_dir).map_err(std::io::Error::other)?;
    store.conn.execute_batch("CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT); UPDATE runs SET status='interrupted' WHERE status IN ('running','starting');")?;
    if store
        .get("activeSessionId")
        .map_err(std::io::Error::other)?
        .is_none()
    {
        store.begin_draft(None).map_err(std::io::Error::other)?;
    }
    let credential_service = app.config().identifier.clone();
    let model_credentials = ModelCredentials::new(credential_service.clone(), &data_dir);
    let legacy_database = if credential_service != "com.dlow.pet-agent"
        && std::env::var_os("DLOW_PET_DATA_DIR").is_none()
    {
        app.path()
            .app_data_dir()?
            .parent()
            .map(|parent| parent.join("com.dlow.pet-agent/companion.sqlite"))
    } else {
        None
    };
    let _ = ModelCredentials::import_legacy_settings(&store, legacy_database.as_deref());
    let configured = store
        .get("settings")
        .ok()
        .flatten()
        .and_then(|data| serde_json::from_str::<Value>(&data).ok());
    let configured_base = configured
        .as_ref()
        .and_then(|data| data["provider"]["baseUrl"].as_str())
        .unwrap_or("https://www.dlowapi.me/v1");
    let configured_mode = configured
        .as_ref()
        .and_then(|data| data["provider"]["keyStorage"].as_str())
        .unwrap_or(credentials::SYSTEM);
    let hint = configured
        .as_ref()
        .is_some_and(|data| data["provider"]["hasApiKey"] == true);
    let configured_scope = configured.as_ref().and_then(|data| data["provider"]["providerId"].as_str());
    let has_model_key = model_credentials
        .configured_scoped(configured_base, configured_mode, hint, configured_scope)
        .unwrap_or(false);
    let state = Arc::new(AppState {
        updates: updates::Updates::default(),
        updating: AtomicBool::new(false),
        app_version: app.package_info().version.to_string(),
        store: Mutex::new(store),
        runtime: Runtime::new(),
        browser: embedded_browser::Browser::default(),
        side_chat: Mutex::new(None),
        terminals: Arc::new(terminal::Terminals::default()),
        computer: Arc::new(computer::ComputerService::new()),
        vault: FileVault {
            root: data_dir.join("files"),
        },
        approvals: Mutex::new(HashMap::new()),
        decisions: Mutex::new(HashMap::new()),
        account: AccountState::new(credential_service),
        credentials: model_credentials,
        data_dir,
        run: Mutex::new(None),
        reminder_changed: tokio::sync::Notify::new(),
        admission: tokio::sync::Mutex::new(()),
        has_key: AtomicBool::new(has_model_key),
    });
    app.manage(Arc::clone(&state));
    let workbench = MenuItem::with_id(
        app,
        "workbench",
        "打开 DLOWAPI / Open DLOWAPI",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "退出 / Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&workbench, &quit])?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("DLOWAPI")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "workbench" => {
                let _ = open_window(app.clone(), "workbench".into());
            }
            "quit" => {
                if app.state::<Arc<AppState>>().is_busy() {
                    let _ = open_window(app.clone(), "workbench".into());
                    let _ = app.emit("quit-blocked", ());
                } else {
                    save_pet_position(app);
                    app.exit(0);
                }
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    if let Some(window) = app.get_webview_window("pet") {
        if let Some(monitor) = window.primary_monitor()? {
            let saved = state
                .store
                .lock()
                .unwrap()
                .get("petPosition")
                .ok()
                .flatten()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok());
            let size = monitor.size();
            let origin = monitor.position();
            let scale = monitor.scale_factor();
            let default_x = origin.x + size.width as i32 - (280.0 * scale) as i32;
            let default_y = origin.y + size.height as i32 - (500.0 * scale) as i32;
            let saved_position =
                saved.and_then(|v| Some((v["x"].as_i64()? as i32, v["y"].as_i64()? as i32)));
            let position = saved_position
                .filter(|(x, y)| {
                    window
                        .available_monitors()
                        .unwrap_or_default()
                        .iter()
                        .any(|m| {
                            *x >= m.position().x
                                && *y >= m.position().y
                                && *x + 240 < m.position().x + m.size().width as i32
                                && *y + 340 < m.position().y + m.size().height as i32
                        })
                })
                .unwrap_or((default_x, default_y));
            window.set_position(tauri::PhysicalPosition::new(position.0, position.1))?;
        }
        window.hide()?;
    }
    open_window(app.handle().clone(), "workbench".into()).map_err(std::io::Error::other)?;
    let handle = app.handle().clone();
    let scheduler = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        loop {
            let now = now_ms();
            let (due, next) = {
                let mut store = scheduler.store.lock().unwrap();
                (store.claim_due(now).unwrap_or_default(), store.next_due())
            };
            if !due.is_empty() {
                let _ = handle.emit("host-changed", ());
                let _ = handle.emit("reminder-due", &due);
                let title = if due.len() == 1 {
                    "DLOWAPI · 提醒时间到了".to_string()
                } else {
                    format!("DLOWAPI · 有 {} 项提醒", due.len())
                };
                let body = if due.len() == 1 {
                    due[0].title.clone()
                } else {
                    "打开 DLOWAPI 查看，完成或延后这些提醒。".into()
                };
                let _ = handle
                    .notification()
                    .builder()
                    .title(title)
                    .body(body)
                    .show();
            }
            let wait = next
                .map(|time| (time - now_ms()).clamp(20, 30_000) as u64)
                .unwrap_or(30_000);
            tokio::select! { _=tokio::time::sleep(Duration::from_millis(wait))=>{}, _=scheduler.reminder_changed.notified()=>{} }
        }
    });
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let idle = now_ms() - *state.runtime.last_activity.lock().unwrap() > 300_000;
            if idle && !state.is_busy() && state.side_chat.lock().unwrap().is_none() && state.runtime.status.lock().unwrap().state == "ready" {
                let _ = Runtime::stop(&state, &handle).await;
            }
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = open_window(app.clone(), "workbench".into());
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(setup_app)
        .on_window_event(|window, event| {
            if window.label() == "workbench" && matches!(event,tauri::WindowEvent::Destroyed) {
                let app=window.app_handle();
                app.state::<Arc<AppState>>().browser.close_all(app);
                let state=Arc::clone(&app.state::<Arc<AppState>>());
                tauri::async_runtime::spawn(async move {
                    let _admission=state.admission.lock().await;
                    let id=state.side_chat.lock().unwrap().take().map(|(id,_)|id);
                    if let Some(id)=id{let _=state.runtime.request("side_chat_close",json!({"id":id})).await;}
                });
            }
            if window.label() == "pet" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(|invoke| {
            if !embedded_browser::trusted(invoke.message.webview_ref().label()) {
                invoke.resolver.reject("Browser pages cannot call product commands");
                return true;
            }
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>)->bool = tauri::generate_handler![
            embedded_browser::embedded_browser_action,
            embedded_browser::embedded_browser_layout,
            side_chat::side_chat_open,
            side_chat::side_chat_action,
            access::set_access_mode,
            updates::get_update_status,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            skills::choose_skill,
            skills::refresh_skills,
            skills::skill_action,
            get_snapshot,
            create_reminder,
            update_reminder,
            save_settings,
            create_session,
            web::browser_preview,
            web::browser_interact,
            web::open_chat_link,
            web::show_browser,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            conversations::delete_session,
            conversations::remove_workspace,
            select_session,
            set_session_archived,
            send_message,
            cancel_run,
            stop_runtime,
            computer::inspect_computer_use,
            test_connection,
            choose_workspace,
            configure_workspace,
            workspace::select_workspace,
            workspace_action,
            open_window,
            set_pet_visible,
            set_pet_passthrough,
            quit_app,
            resolve_approval,
            choose_files,
            open_asset,
            account_login,
            account_verify,
            account_connect,
            account_refresh,
            account_logout,
            provider_usage,
            preview_asset,
            upload_asset,
            export_asset,
            get_transcript
        ];
            handler(invoke)
        })
        .build(tauri::generate_context!())
        .expect("Cannot initialize DLOWAPI")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                let _ = open_window(app.clone(), "workbench".into());
            }
            if let tauri::RunEvent::Exit = event {
                save_pet_position(app);
                let state = app.state::<Arc<AppState>>();
                state.runtime.cleanup_browsers();
                state.computer.terminate();
                state.terminals.close_all();
                if let Ok(mut child) = state.runtime.child.try_lock() {
                    if let Some(process) = child.as_mut() {
                        let _ = process.start_kill();
                    }
                };
            }
        });
}
