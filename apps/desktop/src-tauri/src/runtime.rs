use crate::{now_ms, AppState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex as AsyncMutex},
};
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub state: String,
    pub pid: Option<u32>,
    pub error: Option<String>,
}

pub struct Runtime {
    pub child: AsyncMutex<Option<Child>>,
    pub stdin: AsyncMutex<Option<ChildStdin>>,
    pub pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>,
    pub status: Mutex<RuntimeStatus>,
    pub last_activity: Mutex<i64>,
    #[cfg(unix)]
    browsers: Mutex<HashMap<u32, u64>>,
    tree: Mutex<Option<crate::platform::ProcessTree>>,
}

impl Runtime {
    pub fn new() -> Self {
        Self {
            child: AsyncMutex::new(None),
            stdin: AsyncMutex::new(None),
            pending: Mutex::new(HashMap::new()),
            status: Mutex::new(RuntimeStatus {
                state: "stopped".into(),
                ..Default::default()
            }),
            last_activity: Mutex::new(now_ms()),
            #[cfg(unix)]
            browsers: Mutex::new(HashMap::new()),
            tree: Mutex::new(None),
        }
    }

    pub fn register_browser(&self, pid: u32) -> Result<(), String> {
        #[cfg(unix)]
        {
            if unsafe { libc::getpgid(pid as i32) } != pid as i32 {
                return Err("Browser is not in its own process group".into());
            }
            let start = process_start(pid).ok_or("Cannot verify the browser process identity")?;
            self.browsers.lock().unwrap().insert(pid, start);
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
        }
        Ok(())
    }

    pub fn cleanup_browsers(&self) {
        self.tree.lock().unwrap().take();
        #[cfg(unix)]
        for (pid, start) in self.browsers.lock().unwrap().drain() {
            if process_start(pid) == Some(start)
                && unsafe { libc::getpgid(pid as i32) } == pid as i32
            {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                }
            }
        }
    }

    pub async fn write(&self, value: &Value) -> Result<(), String> {
        let mut stdin = self.stdin.lock().await;
        let input = stdin.as_mut().ok_or("Agent runtime is not running")?;
        let mut bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        input
            .write_all(&bytes)
            .await
            .map_err(|_| "Agent runtime connection closed".to_string())?;
        input
            .flush()
            .await
            .map_err(|_| "Agent runtime connection closed".to_string())
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        if let Err(error) = self
            .write(&json!({"id":id,"method":method,"params":params}))
            .await
        {
            self.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        let result = tokio::time::timeout(Duration::from_secs(15), rx).await;
        self.pending.lock().unwrap().remove(&id);
        match result {
            Ok(Ok(value)) => value,
            _ => Err("Agent runtime did not respond in time".into()),
        }
    }

    pub fn ensure<'a>(
        state: &'a Arc<AppState>,
        app: &'a AppHandle,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
        Box::pin(async move {
            let mut child = state.runtime.child.lock().await;
            if let Some(process) = child.as_mut() {
                if process.try_wait().map_err(|e| e.to_string())?.is_none() {
                    return Ok(());
                }
            }
            *state.runtime.status.lock().unwrap() = RuntimeStatus {
                state: "starting".into(),
                ..Default::default()
            };
            let _ = app.emit("host-changed", ());
            let resources = if cfg!(debug_assertions) {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
            } else {
                app.path()
                    .resource_dir()
                    .map_err(|e| e.to_string())?
                    .join("resources")
            };
            let resources = crate::platform::worker_path(&resources);
            let data_dir = crate::platform::worker_path(&state.data_dir);
            let node = resources.join(if cfg!(windows) { "node.exe" } else { "node" });
            let script = resources.join("runtime.mjs");
            if !node.is_file() || !script.is_file() {
                return Err(
                "Runtime package is missing. Run bun run build before starting the desktop app."
                    .into(),
            );
            }
            let mut command = Command::new(node);
            command
                .arg(script)
                .arg(data_dir.join("sessions"))
                .current_dir(&data_dir)
                .env_clear()
                .env("NODE_NO_WARNINGS", "1")
                .env("DLOW_PET_RESOURCE_DIR", &resources)
                .env("PATH", {
                    let home = std::env::var("HOME").unwrap_or_default();
                    let original = std::env::var_os("PATH").unwrap_or_default();
                    let mut paths = vec![resources.clone()];
                    if !home.is_empty() {
                        for path in [".bun/bin", ".cargo/bin", ".local/bin"] {
                            paths.push(PathBuf::from(&home).join(path));
                        }
                    }
                    paths.extend(std::env::split_paths(&original));
                    #[cfg(unix)]
                    for path in [
                        "/opt/homebrew/bin",
                        "/usr/local/bin",
                        "/usr/bin",
                        "/bin",
                        "/usr/sbin",
                        "/sbin",
                    ] {
                        paths.push(PathBuf::from(path));
                    }
                    std::env::join_paths(paths).unwrap_or_default()
                })
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            command.envs(crate::platform::worker_environment());
            #[cfg(windows)]
            {
                command.creation_flags(0x08000000);
                for name in ["SYSTEMROOT", "WINDIR", "TEMP", "TMP"] {
                    if let Some(value) = std::env::var_os(name) {
                        command.env(name, value);
                    }
                }
            }
            let mut process = command
                .spawn()
                .map_err(|e| format!("Cannot start bundled Node runtime: {e}"))?;
            let pid = process.id();
            let tree = crate::platform::ProcessTree::attach(pid.ok_or("Runtime PID is unavailable")?)?;
            *state.runtime.tree.lock().unwrap() = Some(tree);
            let stdout = process
                .stdout
                .take()
                .ok_or("Runtime output is unavailable")?;
            *state.runtime.stdin.lock().await = process.stdin.take();
            *state.runtime.status.lock().unwrap() = RuntimeStatus {
                state: "starting".into(),
                pid,
                error: None,
            };
            *state.runtime.last_activity.lock().unwrap() = now_ms();
            *child = Some(process);
            let state = Arc::clone(state);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if line.len() > 24 * 1024 * 1024 {
                        break;
                    }
                    let Ok(message) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    match message["kind"].as_str() {
                        Some("ui-request") => {
                            let app = app.clone();
                            let state = Arc::clone(&state);
                            tauri::async_runtime::spawn(async move {
                                let result = crate::web::dispatch(
                                    &app,
                                    message["method"].as_str().unwrap_or(""),
                                    message["args"].clone(),
                                )
                                .await;
                                let response = match result {
                                    Ok(value) => {
                                        json!({"kind":"ui-result","id":message["id"],"ok":true,"result":value})
                                    }
                                    Err(error) => {
                                        json!({"kind":"ui-result","id":message["id"],"ok":false,"error":error})
                                    }
                                };
                                let _ = state.runtime.write(&response).await;
                            });
                        }
                        Some("ready") if message["protocolVersion"] == 1 => {
                            state.runtime.status.lock().unwrap().state = "ready".into();
                            let _ = app.emit("host-changed", ());
                        }
                        Some("response") => {
                            if let Some(id) = message["id"].as_str() {
                                if let Some(sender) =
                                    state.runtime.pending.lock().unwrap().remove(id)
                                {
                                    let result = if message["ok"] == true {
                                        Ok(message["result"].clone())
                                    } else {
                                        Err(message["error"]
                                            .as_str()
                                            .unwrap_or("Runtime request failed")
                                            .into())
                                    };
                                    let _ = sender.send(result);
                                }
                            }
                        }
                        Some("tool") => {
                            let state = Arc::clone(&state);
                            let app = app.clone();
                            tauri::async_runtime::spawn(async move {
                                let result = state.execute_capability(&app, &message).await;
                                let response = match result {
                                    Ok(result) => {
                                        json!({"kind":"tool-result","id":message["id"],"ok":true,"result":result})
                                    }
                                    Err(error) => {
                                        json!({"kind":"tool-result","id":message["id"],"ok":false,"error":error})
                                    }
                                };
                                let _ = state.runtime.write(&response).await;
                                state.reminder_changed.notify_one();
                                let _ = app.emit("host-changed", ());
                            });
                        }
                        Some("event") => {
                            let event = &message["event"];
                            let event_type = event["type"].as_str().unwrap_or("");
                            if matches!(
                                event_type,
                                "run.completed" | "run.failed" | "run.cancelled"
                            ) {
                                let status = event_type.trim_start_matches("run.");
                                let owns_run =
                                    state.run.lock().unwrap().as_ref().is_some_and(|run| {
                                        Some(run.id.as_str()) == event["runId"].as_str()
                                    });
                                if owns_run {
                                    if let Some(id) = event["runId"].as_str() {
                                        state.end_task_permissions(id);
                                        state.computer.revoke(id);
                                    }
                                    state.computer.stop().await;
                                    if let Some(run) = state.run.lock().unwrap().as_mut() {
                                        run.status = status.into();
                                        run.error =
                                            event["payload"]["error"].as_str().map(str::to_string);
                                        let _ = state.store.lock().unwrap().conn.execute(
                                            "UPDATE runs SET status=?2,error=?3 WHERE id=?1",
                                            rusqlite::params![run.id, run.status, run.error],
                                        );
                                    }
                                    state.runtime.status.lock().unwrap().state = "ready".into();
                                    *state.runtime.last_activity.lock().unwrap() = now_ms();
                                }
                            }
                            let _ = app.emit("domain-event", event);
                            if !matches!(
                                event_type,
                                "message.delta" | "tool.progress" | "context.updated"
                            ) {
                                let _ = app.emit("host-changed", ());
                            }
                        }
                        _ => {}
                    }
                }
                let unexpected = {
                    let mut status = state.runtime.status.lock().unwrap();
                    if status.pid == pid && status.state != "stopped" {
                        status.state = "failed".into();
                        status.error = Some("Agent runtime stopped unexpectedly".into());
                        true
                    } else {
                        false
                    }
                };
                if unexpected {
                    if let Some(run) = state.run.lock().unwrap().as_ref() {
                        state.computer.revoke(&run.id);
                        state.end_task_permissions(&run.id);
                    }
                    state.computer.stop().await;
                    state.runtime.cleanup_browsers();
                    if let Some(run) = state.run.lock().unwrap().as_mut() {
                        if matches!(run.status.as_str(), "running" | "starting") {
                            run.status = "interrupted".into();
                            let _ = state.store.lock().unwrap().conn.execute(
                                "UPDATE runs SET status='interrupted' WHERE id=?1",
                                [&run.id],
                            );
                        }
                    }
                    for (_, sender) in state.runtime.pending.lock().unwrap().drain() {
                        let _ = sender.send(Err("Agent runtime stopped".into()));
                    }
                    let _ = app.emit("host-changed", ());
                }
            });
            Ok(())
        })
    }

    pub async fn stop(state: &Arc<AppState>, app: &AppHandle) -> Result<(), String> {
        let _admission = state.admission.lock().await;
        if state.is_busy() {
            return Err("Stop the current task before shutting down the runtime".into());
        }
        state.runtime.status.lock().unwrap().state = "stopped".into();
        if state.runtime.stdin.lock().await.is_some() {
            let _ = state.runtime.request("shutdown", json!({})).await;
        }
        if let Some(mut process) = state.runtime.child.lock().await.take() {
            if tokio::time::timeout(Duration::from_secs(3), process.wait())
                .await
                .is_err()
            {
                let _ = process.kill().await;
            }
        }
        *state.runtime.stdin.lock().await = None;
        state.runtime.cleanup_browsers();
        state.computer.stop().await;
        *state.runtime.status.lock().unwrap() = RuntimeStatus {
            state: "stopped".into(),
            ..Default::default()
        };
        let _ = app.emit("host-changed", ());
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn process_start(pid: u32) -> Option<u64> {
    unsafe extern "C" {
        fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut libc::c_void) -> i32;
    }
    let mut usage = [0u64; 12];
    if unsafe { proc_pid_rusage(pid as i32, 0, usage.as_mut_ptr().cast()) } == 0 {
        Some(usage[10])
    } else {
        None
    }
}
#[cfg(target_os = "linux")]
pub(crate) fn process_start(pid: u32) -> Option<u64> {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()?
        .rsplit_once(") ")?
        .1
        .split_whitespace()
        .nth(19)?
        .parse()
        .ok()
}
