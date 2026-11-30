//! Only the native host may choose, verify and install an update.
use crate::{runtime::Runtime, AppState};
use serde::Serialize;
use std::sync::{atomic::Ordering, Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub phase: String,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
}

#[derive(Default)]
struct Candidate {
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updates {
    status: Mutex<UpdateStatus>,
    candidate: tokio::sync::Mutex<Candidate>,
}

impl Updates {
    fn publish(&self, app: &AppHandle, phase: &str) -> UpdateStatus {
        let mut status = self.status.lock().unwrap();
        status.phase = phase.into();
        status.current_version = app.package_info().version.to_string();
        let result = status.clone();
        let _ = app.emit("app-update", &result);
        result
    }

    fn fail(&self, app: &AppHandle, message: &str) -> String {
        self.status.lock().unwrap().error = Some(message.into());
        self.publish(app, "error");
        message.into()
    }
}

#[tauri::command]
pub fn get_update_status(app: AppHandle, state: State<Arc<AppState>>) -> UpdateStatus {
    let mut status = state.updates.status.lock().unwrap().clone();
    status.current_version = app.package_info().version.to_string();
    if status.phase.is_empty() {
        status.phase = "idle".into();
    }
    status
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateStatus, String> {
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return Err("In-app updates require Windows or macOS.".into());
    }
    // Preview has a separate application identity and data / Keychain namespace.
    // It must never replace itself with an artifact from the stable channel.
    if app.config().identifier == "com.dlow.pet-agent.preview" {
        return Err("Preview builds use a separate data directory. Install preview updates manually.".into());
    }
    let mut candidate = state
        .updates
        .candidate
        .try_lock()
        .map_err(|_| "An update operation is already in progress.")?;
    *candidate = Candidate::default();
    *state.updates.status.lock().unwrap() = UpdateStatus::default();
    state.updates.publish(&app, "checking");
    let result = async {
        let updater = app
            .updater_builder()
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| ())?;
        updater.check().await.map_err(|_| ())
    }
    .await;
    match result {
        Ok(Some(update)) => {
            if update.download_url.scheme() != "https" {
                return Err(state
                    .updates
                    .fail(&app, "The update download must use HTTPS."));
            }
            {
                let mut status = state.updates.status.lock().unwrap();
                status.version = Some(update.version.clone());
                status.notes = update.body.clone();
            }
            candidate.update = Some(update);
            Ok(state.updates.publish(&app, "available"))
        }
        Ok(None) => Ok(state.updates.publish(&app, "current")),
        Err(()) => Err(state.updates.fail(
            &app,
            "Unable to check GitHub for updates. Please try again later.",
        )),
    }
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateStatus, String> {
    let mut candidate = state
        .updates
        .candidate
        .try_lock()
        .map_err(|_| "An update operation is already in progress.")?;
    candidate.bytes = None;
    let update = candidate
        .update
        .as_ref()
        .ok_or("Check for an update first.")?;
    {
        let mut status = state.updates.status.lock().unwrap();
        status.error = None;
        status.downloaded = 0;
        status.total = None;
    }
    state.updates.publish(&app, "downloading");
    let mut last_emit = std::time::Instant::now();
    let bytes = update.download(|chunk, total| {
        let mut status = state.updates.status.lock().unwrap();
        status.downloaded += chunk as u64;
        status.total = total;
        if last_emit.elapsed() >= Duration::from_millis(150) {
            let _ = app.emit("app-update", &*status);
            last_emit = std::time::Instant::now();
        }
    }, || {}).await.map_err(|_| state.updates.fail(&app, "Update download or signature verification failed. Your current application is unchanged."))?;
    // download() verifies both the artifact signature and its signed version.
    candidate.bytes = Some(bytes);
    Ok(state.updates.publish(&app, "ready"))
}

struct Installing<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for Installing<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let candidate = state
        .updates
        .candidate
        .try_lock()
        .map_err(|_| "An update operation is already in progress.")?;
    let update = candidate
        .update
        .as_ref()
        .ok_or("Download an update first.")?;
    let bytes = candidate
        .bytes
        .as_ref()
        .ok_or("Download an update first.")?;
    if state.is_busy() {
        return Err("Finish or stop the current task before updating.".into());
    }
    state.updating.store(true, Ordering::SeqCst);
    let _installing = Installing(&state.updating);
    Runtime::stop(&state, &app).await?;
    // A new turn checks updating after taking the same admission lock.
    let _admission = state.admission.lock().await;
    state.updates.publish(&app, "installing");
    // No transcript or credential format is changed by this release. Back up SQLite
    // with its online API, including committed WAL data, without copying any secrets.
    let backup = state.data_dir.join("backups");
    std::fs::create_dir_all(&backup).map_err(|_| {
        state.updates.fail(
            &app,
            "Cannot create the update backup. The update was not installed.",
        )
    })?;
    let path = backup.join(format!("before-update-{}.sqlite", uuid::Uuid::new_v4()));
    state
        .store
        .lock()
        .unwrap()
        .conn
        .backup("main", &path, None)
        .map_err(|_| {
            state.updates.fail(
                &app,
                "Cannot create the update backup. The update was not installed.",
            )
        })?;
    update.install(bytes).map_err(|_| {
        state.updates.fail(
            &app,
            "Unable to install the update. Check available disk space and application permissions.",
        )
    })?;
    app.restart();
}
