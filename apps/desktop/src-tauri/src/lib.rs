pub mod account;
pub mod assets;
mod capabilities;
mod credentials;
mod runtime;
pub mod store;
mod web;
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
    AppHandle, Emitter, Listener, Manager, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;
use web::{get_transcript, open_web_workbench};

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
    runtime: Runtime,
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
    fn is_busy(&self) -> bool {
        self.run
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
        for name in ["office", "browser"] {
            if !settings["capabilities"][name].is_boolean() {
                settings["capabilities"][name] = json!(true);
            }
        }
        Ok(settings)
    }

    fn snapshot(&self) -> Result<Value, String> {
        let settings = self.settings()?;
        let (reminders, active_id, indices) = {
            let store = self.store.lock().unwrap();
            let reminders = store.reminders()?;
            let active_id = store.get("activeSessionId")?.unwrap_or_default();
            let mut query = store
                .conn
                .prepare(
                    "SELECT id,title,created_at FROM sessions ORDER BY created_at DESC LIMIT 100",
                )
                .map_err(|e| e.to_string())?;
            let indices = query
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            (reminders, active_id, indices)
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
                    json!({"id":id,"title":value["title"],"createdAt":value["createdAt"],"updatedAt":value["updatedAt"],"messages":value["messages"]})
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    json!({"id":id,"title":title,"createdAt":created_at,"updatedAt":created_at,"messages":[]})
                }
                Err(_) => return Err("Cannot read conversation history".into()),
            };
            sessions.push(session);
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
            json!({"settings":settings,"reminders":reminders,"sessions":sessions,"activeSessionId":active_id,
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
fn save_settings(
    app: AppHandle,
    state: State<Arc<AppState>>,
    mut settings: Value,
    api_key: Option<String>,
) -> Result<(), String> {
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
    settings["provider"]["baseUrl"] = json!(normalized);
    settings["petSize"] = json!(pet_size);
    settings["language"] = json!(language);
    settings["activeSkin"] = json!("dlow.white-bear");
    if let Some(key) = api_key.filter(|key| !key.trim().is_empty()) {
        if key.len() > 8192 {
            return Err("API key is too long".into());
        }
        state
            .credentials
            .entry(
                settings["provider"]["baseUrl"]
                    .as_str()
                    .ok_or("Missing model URL")?,
            )?
            .set_password(key.trim())
            .map_err(|e| format!("Cannot save the API key securely: {e}"))?;
        state.has_key.store(true, Ordering::Relaxed);
    }
    state.has_key.store(
        state
            .credentials
            .entry(
                settings["provider"]["baseUrl"]
                    .as_str()
                    .ok_or("Missing model URL")?,
            )?
            .get_password()
            .is_ok(),
        Ordering::Relaxed,
    );
    settings["provider"]["hasApiKey"] = json!(state.has_key.load(Ordering::Relaxed));
    let stored = json!({
        "provider":{"baseUrl":settings["provider"]["baseUrl"],"model":settings["provider"]["model"],"hasApiKey":state.has_key.load(Ordering::Relaxed)},
        "petSize":pet_size,"language":settings["language"],"activeSkin":"dlow.white-bear",
        "reducedMotion":settings["reducedMotion"].as_bool().unwrap_or(false),
        "capabilities":{"office":settings["capabilities"]["office"].as_bool().unwrap_or(true),"browser":settings["capabilities"]["browser"].as_bool().unwrap_or(true)}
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
fn create_session(app: AppHandle, state: State<Arc<AppState>>) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let store = state.store.lock().unwrap();
    store
        .conn
        .execute(
            "INSERT INTO sessions(id,title,created_at) VALUES(?1,'',?2)",
            rusqlite::params![id, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    store.set("activeSessionId", &id)?;
    let _ = app.emit("host-changed", ());
    Ok(id)
}

#[tauri::command]
fn select_session(app: AppHandle, state: State<Arc<AppState>>, id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    let exists: bool = store
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)",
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
async fn send_message(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    message: String,
    request_id: String,
    attachment_ids: Option<Vec<String>>,
) -> Result<RunSnapshot, String> {
    let _admission = state.admission.lock().await;
    if message.trim().is_empty() || message.chars().count() > 16_000 {
        return Err("Message must contain 1–16000 characters".into());
    }
    Uuid::parse_str(&request_id).map_err(|_| "Invalid request ID")?;
    Uuid::parse_str(&session_id).map_err(|_| "Invalid session ID")?;
    let settings = state.settings()?;
    let api_key = state
        .credentials
        .entry(
            settings["provider"]["baseUrl"]
                .as_str()
                .ok_or("Missing model URL")?,
        )?
        .get_password()
        .map_err(|_| "Configure your API key in settings first")?;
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
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1)",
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
    let _ = app.emit("host-changed", ());
    let result=async {
        Runtime::ensure(&state,&app).await?;
        state.runtime.request("submit",json!({"sessionId":session_id,"message":message.trim(),"requestId":request_id,
            "apiKey":api_key,"baseUrl":settings["provider"]["baseUrl"],"model":settings["provider"]["model"],"capabilities":settings["capabilities"],"attachments":attachments})).await?;
        Ok::<(),String>(())
    }.await;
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
    let run_id = state
        .run
        .lock()
        .unwrap()
        .as_ref()
        .map(|run| run.id.clone())
        .ok_or("No active task")?;
    state
        .runtime
        .request("cancel", json!({"runId":run_id}))
        .await?;
    Ok(())
}

#[tauri::command]
async fn stop_runtime(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    Runtime::stop(&state, &app).await
}

#[tauri::command]
async fn test_connection(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let settings = state.settings()?;
    let key = state
        .credentials
        .entry(
            settings["provider"]["baseUrl"]
                .as_str()
                .ok_or("Missing model URL")?,
        )?
        .get_password()
        .map_err(|_| "Configure an API key first")?;
    let base = settings["provider"]["baseUrl"]
        .as_str()
        .ok_or("Missing base URL")?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(format!("{base}/models"))
        .bearer_auth(key)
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
        json!({"modelCount":models.len(),"selectedModelListed":models.iter().any(|model|model["id"]==selected)}),
    )
}

#[tauri::command]
fn open_window(app: AppHandle, kind: String) -> Result<(), String> {
    if !matches!(kind.as_str(), "panel" | "workbench") {
        return Err("Unknown window".into());
    }
    if let Some(window) = app.get_webview_window(&kind) {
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
        "Dlow Pet · 随手聊"
    } else {
        "Dlow Pet · 工作台"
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
    store.conn.execute_batch("CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT); UPDATE runs SET status='interrupted' WHERE status IN ('running','starting');")?;
    if store
        .get("activeSessionId")
        .map_err(std::io::Error::other)?
        .is_none()
    {
        let id = Uuid::new_v4().to_string();
        store.conn.execute(
            "INSERT INTO sessions(id,title,created_at) VALUES(?1,'',?2)",
            rusqlite::params![id, now_ms()],
        )?;
        store
            .set("activeSessionId", &id)
            .map_err(std::io::Error::other)?;
    }
    let credential_service = app.config().identifier.clone();
    let model_credentials = ModelCredentials::new(credential_service.clone());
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
    let _ = model_credentials.migrate(&store, legacy_database.as_deref());
    let configured = store
        .get("settings")
        .ok()
        .flatten()
        .and_then(|data| serde_json::from_str::<Value>(&data).ok());
    let configured_base = configured
        .as_ref()
        .and_then(|data| data["provider"]["baseUrl"].as_str())
        .unwrap_or("https://www.dlowapi.me/v1");
    let has_model_key = model_credentials
        .entry(configured_base)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .is_some();
    let state = Arc::new(AppState {
        store: Mutex::new(store),
        runtime: Runtime::new(),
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
    let signals = Arc::clone(&state);
    app.listen("host-changed", move |_| {
        let state = Arc::clone(&signals);
        tauri::async_runtime::spawn(async move {
            let _ = state.runtime.write(&json!({"kind":"host-changed"})).await;
        });
    });
    let show = MenuItem::with_id(app, "show", "显示白熊 / Show pet", true, None::<&str>)?;
    let workbench = MenuItem::with_id(
        app,
        "workbench",
        "打开工作台 / Workbench",
        true,
        None::<&str>,
    )?;
    let restore = MenuItem::with_id(
        app,
        "restore",
        "恢复点击 / Restore interaction",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "退出 / Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &workbench, &restore, &quit])?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("Dlow Pet · 你的桌面伙伴")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" | "restore" => {
                if let Some(window) = app.get_webview_window("pet") {
                    let _ = window.set_ignore_cursor_events(false);
                    let _ = window.show();
                }
            }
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
        window.show()?;
    }
    if std::env::args().any(|arg| arg == "--workbench") {
        open_window(app.handle().clone(), "workbench".into()).map_err(std::io::Error::other)?;
    }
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
                if let Some(window) = handle.get_webview_window("pet") {
                    let _ = window.show();
                }
                let title = if due.len() == 1 {
                    "Dlow Pet · 提醒时间到了".to_string()
                } else {
                    format!("Dlow Pet · 有 {} 项提醒", due.len())
                };
                let body = if due.len() == 1 {
                    due[0].title.clone()
                } else {
                    "打开白熊查看，完成或延后这些提醒。".into()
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
            if idle && !state.is_busy() && state.runtime.status.lock().unwrap().state == "ready" {
                let _ = Runtime::stop(&state, &handle).await;
            }
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(window) = app.get_webview_window("pet") {
                let _ = window.show();
            }
            if args.iter().any(|arg| arg == "--workbench") {
                let _ = open_window(app.clone(), "workbench".into());
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(setup_app)
        .on_window_event(|window, event| {
            if window.label() == "pet" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            create_reminder,
            update_reminder,
            save_settings,
            create_session,
            select_session,
            send_message,
            cancel_run,
            stop_runtime,
            test_connection,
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
            open_web_workbench,
            get_transcript
        ])
        .build(tauri::generate_context!())
        .expect("Cannot initialize Dlow Pet")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                save_pet_position(app);
                let state = app.state::<Arc<AppState>>();
                state.runtime.cleanup_browsers();
                if let Ok(mut child) = state.runtime.child.try_lock() {
                    if let Some(process) = child.as_mut() {
                        let _ = process.start_kill();
                    }
                };
            }
        });
}
