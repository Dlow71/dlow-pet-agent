use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, Mutex as AsyncMutex},
};
use uuid::Uuid;

/// The host owns both the sidecar and every private detached Codex broker it starts.
/// The shared, user-installed Computer Use service is never killed by this product.
pub struct ComputerService {
    child: AsyncMutex<Option<Child>>,
    stdin: AsyncMutex<Option<ChildStdin>>,
    gate: AsyncMutex<()>,
    stop_gate: AsyncMutex<()>,
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>,
    #[cfg(unix)]
    brokers: Mutex<HashMap<u32, u64>>,
    generation: AtomicU64,
    closing: AtomicBool,
    active_run: Mutex<Option<String>>,
    tree: Mutex<Option<crate::platform::ProcessTree>>,
}

#[derive(Clone)]
pub struct ServicePaths {
    pub node: PathBuf,
    pub script: PathBuf,
    pub state_root: PathBuf,
}

impl ComputerService {
    pub fn new() -> Self {
        Self {
            child: AsyncMutex::new(None),
            stdin: AsyncMutex::new(None),
            gate: AsyncMutex::new(()),
            stop_gate: AsyncMutex::new(()),
            pending: Mutex::new(HashMap::new()),
            #[cfg(unix)]
            brokers: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(0),
            closing: AtomicBool::new(false),
            active_run: Mutex::new(None),
            tree: Mutex::new(None),
        }
    }

    pub fn begin(&self, run_id: &str) {
        *self.active_run.lock().unwrap() = Some(run_id.to_owned());
    }

    pub fn revoke(&self, run_id: &str) {
        let mut active = self.active_run.lock().unwrap();
        if active.as_deref() == Some(run_id) {
            *active = None;
        }
    }

    fn check_run(&self, run_id: Option<&str>) -> Result<(), String> {
        if self.closing.load(Ordering::SeqCst)
            || run_id.is_some_and(|id| self.active_run.lock().unwrap().as_deref() != Some(id))
        {
            return Err("Computer Use access for this task has ended".into());
        }
        Ok(())
    }

    fn fail_pending(&self, message: &str) {
        for (_, sender) in self.pending.lock().unwrap().drain() {
            let _ = sender.send(Err(message.to_owned()));
        }
    }

    fn cleanup_brokers(&self) {
        self.tree.lock().unwrap().take();
        #[cfg(unix)]
        for (pid, start) in self.brokers.lock().unwrap().drain() {
            if crate::runtime::process_start(pid) == Some(start)
                && unsafe { libc::getpgid(pid as i32) } == pid as i32
            {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
        }
    }

    /// Also usable from the synchronous application-exit callback.
    pub fn terminate(&self) {
        self.closing.store(true, Ordering::SeqCst);
        *self.active_run.lock().unwrap() = None;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.fail_pending("Computer Use stopped; an in-flight action may already have run");
        self.cleanup_brokers();
        if let Ok(mut process) = self.child.try_lock() {
            if let Some(process) = process.as_mut() {
                let _ = process.start_kill();
            }
        }
    }

    async fn ensure(self: &Arc<Self>, paths: &ServicePaths) -> Result<(), String> {
        let mut child = self.child.lock().await;
        if self.closing.load(Ordering::SeqCst) {
            return Err("Computer Use is stopping".into());
        }
        if let Some(process) = child.as_mut() {
            if process.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Ok(());
            }
        }
        if !paths.node.is_file() || !paths.script.is_file() {
            return Err("The bundled Codex Computer Use adapter is missing. Reinstall the complete application.".into());
        }
        std::fs::create_dir_all(&paths.state_root).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&paths.state_root, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
        let mut command = Command::new(crate::platform::worker_path(&paths.node));
        command
            .arg(crate::platform::worker_path(&paths.script))
            .arg(crate::platform::worker_path(&paths.state_root))
            .current_dir(crate::platform::worker_path(&paths.state_root))
            .env_clear()
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("NODE_NO_WARNINGS", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        command.envs(crate::platform::worker_environment());
        #[cfg(windows)]
        {
            command.creation_flags(0x08000000);
            let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()));
            command.env("PATH", std::env::join_paths([
                system.join("System32"), system.clone(), system.join("System32/WindowsPowerShell/v1.0")
            ]).map_err(|e| e.to_string())?);
        }
        let mut process = command
            .spawn()
            .map_err(|_| "Cannot start the bundled Codex Computer Use adapter")?;
        *self.tree.lock().unwrap() = Some(crate::platform::ProcessTree::attach(
            process.id().ok_or("Computer Use PID is unavailable")?
        )?);
        let stdout = process
            .stdout
            .take()
            .ok_or("Computer Use output is unavailable")?;
        *self.stdin.lock().await = process.stdin.take();
        *child = Some(process);
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let service = Arc::clone(self);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if generation != service.generation.load(Ordering::SeqCst)
                    || line.len() > 24 * 1024 * 1024
                {
                    break;
                }
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    break;
                };
                if message["kind"] == "process" {
                    #[cfg(unix)]
                    if let Some(pid) = message["pid"]
                        .as_u64()
                        .filter(|pid| *pid > 1 && *pid <= i32::MAX as u64)
                    {
                        let pid = pid as u32;
                        if unsafe { libc::getpgid(pid as i32) } == pid as i32 {
                            if let Some(start) = crate::runtime::process_start(pid) {
                                service.brokers.lock().unwrap().insert(pid, start);
                            }
                        }
                    }
                } else if message["kind"] == "response" {
                    if let Some(id) = message["id"].as_str() {
                        if let Some(sender) = service.pending.lock().unwrap().remove(id) {
                            let result = if message["ok"] == true {
                                Ok(message["result"].clone())
                            } else {
                                Err(message["error"]
                                    .as_str()
                                    .unwrap_or("Computer Use failed")
                                    .chars()
                                    .take(6000)
                                    .collect())
                            };
                            let _ = sender.send(result);
                        }
                    }
                }
            }
            if generation == service.generation.load(Ordering::SeqCst) {
                service.stop().await;
            }
        });
        Ok(())
    }

    pub async fn request(
        self: &Arc<Self>,
        paths: &ServicePaths,
        method: &str,
        params: Value,
        run_id: Option<&str>,
    ) -> Result<Value, String> {
        let _gate = self.gate.lock().await;
        self.check_run(run_id)?;
        self.ensure(paths).await?;
        self.check_run(run_id)?;
        let id = Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), sender);
        let bytes = serde_json::to_vec(&json!({"id":id,"method":method,"params":params}))
            .map_err(|e| e.to_string())?;
        let write = tokio::time::timeout(Duration::from_secs(5), async {
            let mut stdin = self.stdin.lock().await;
            self.check_run(run_id)?;
            let stdin = stdin.as_mut().ok_or("Computer Use is not running")?;
            stdin
                .write_all(&bytes)
                .await
                .map_err(|_| "Computer Use connection closed")?;
            stdin
                .write_all(b"\n")
                .await
                .map_err(|_| "Computer Use connection closed")?;
            stdin
                .flush()
                .await
                .map_err(|_| "Computer Use connection closed".to_string())
        })
        .await
        .unwrap_or_else(|_| Err("Computer Use input timed out".into()));
        if let Err(error) = write {
            self.pending.lock().unwrap().remove(&id);
            self.stop().await;
            return Err(error);
        }
        let result = tokio::time::timeout(
            Duration::from_secs(if method == "execute" { 150 } else { 60 }),
            receiver,
        )
        .await;
        self.pending.lock().unwrap().remove(&id);
        match result {
            Ok(Ok(value)) => value,
            _ => {
                self.stop().await;
                Err("Computer Use timed out or stopped; an action may already have run. Observe before retrying.".into())
            }
        }
    }

    pub async fn stop(&self) {
        let _stop = self.stop_gate.lock().await;
        self.closing.store(true, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.fail_pending("Computer Use stopped; an in-flight action may already have run");
        let mut child = self.child.lock().await;
        let _ = tokio::time::timeout(Duration::from_millis(250), async {
            if let Some(mut input) = self.stdin.lock().await.take() {
                let _ = input.write_all(b"{\"method\":\"close\"}\n").await;
            }
        })
        .await;
        if let Some(mut process) = child.take() {
            if tokio::time::timeout(Duration::from_secs(5), process.wait())
                .await
                .is_err()
            {
                let _ = process.kill().await;
            }
        }
        self.stdin.lock().await.take();
        self.cleanup_brokers();
        self.closing.store(false, Ordering::SeqCst);
    }
}

pub fn service_paths(
    app: &tauri::AppHandle,
    data_dir: &std::path::Path,
) -> Result<ServicePaths, String> {
    use tauri::Manager;
    let resources = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
    } else {
        app.path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join("resources")
    };
    Ok(ServicePaths {
        node: resources.join(if cfg!(windows) { "node.exe" } else { "node" }),
        script: resources.join("codex-computer-service.mjs"),
        state_root: data_dir.join("computer-use"),
    })
}

#[tauri::command]
pub async fn inspect_computer_use(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<crate::AppState>>,
) -> Result<Value, String> {
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return Ok(
            json!({"supported":false,"available":false,"error":"Codex Computer Use requires Windows or macOS."}),
        );
    }
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Wait for the current task before checking Computer Use".into());
    }
    let paths = service_paths(&app, &state.data_dir)?;
    let result = state
        .computer
        .request(&paths, "status", json!({}), None)
        .await;
    state.computer.stop().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn bundled_windows_adapter_reports_real_availability() {
        // Match app.path().resource_dir(), including the Windows verbatim prefix.
        let resources = std::fs::canonicalize(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")).unwrap();
        let root = std::env::temp_dir().join(format!("dlow-installed-computer-{}", Uuid::new_v4()));
        let paths = ServicePaths {
            node: resources.join("node.exe"),
            script: resources.join("codex-computer-service.mjs"),
            state_root: root.clone(),
        };
        let service = Arc::new(ComputerService::new());
        let result = service.request(&paths, "status", json!({}), None).await;
        service.stop().await;
        let value = result.expect("The bundled adapter must return a structured availability result");
        assert_eq!(value["supported"], true);
        assert!(value["available"].is_boolean());
        if std::env::var_os("DLOW_TEST_INSTALLED_COMPUTER_USE").is_some() {
            assert_eq!(value["available"], true, "{value}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    struct Fixture {
        paths: ServicePaths,
        root: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("dlow-computer-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&root).unwrap();
            let script = root.join("protocol-fixture.mjs");
            // Only a protocol/lifecycle fixture. It never pretends to operate a real GUI.
            std::fs::write(&script, r#"
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
const send = value => console.log(JSON.stringify(value));
createInterface({input:process.stdin}).on('line', line => {
  const request = JSON.parse(line);
  if (request.method === 'close') process.exit(0);
  if (request.method === 'hold') return;
  let broker;
  if (request.method === 'broker') {
    broker = spawn(process.execPath, ['-e','setInterval(()=>{},1000)'], {detached:true,stdio:'ignore'});
    send({kind:'process',pid:broker.pid}); broker.unref();
  }
  send({kind:'response',id:request.id,ok:true,result:{pid:process.pid,env:Object.keys(process.env),broker:broker?.pid}});
});
send({kind:'ready'});
"#).unwrap();
            Self {
                paths: ServicePaths {
                    node: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join("resources")
                        .join(if cfg!(windows) { "node.exe" } else { "node" }),
                    script,
                    state_root: root.join("state"),
                },
                root,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[tokio::test]
    async fn task_revocation_rejects_late_calls_even_after_another_task_begins() {
        let service = Arc::new(ComputerService::new());
        let fixture = Fixture::new();
        service.begin("first");
        service.revoke("first");
        service.begin("second");
        service.revoke("first"); // A late terminal event cannot revoke the new task.
        assert!(service
            .request(&fixture.paths, "status", json!({}), Some("first"))
            .await
            .is_err());
        let result = service
            .request(&fixture.paths, "status", json!({}), Some("second"))
            .await
            .unwrap();
        assert!(result["pid"].as_u64().is_some());
        service.stop().await;
    }

    #[tokio::test]
    async fn worker_environment_is_restricted_and_stop_restarts_a_fresh_process() {
        let fixture = Fixture::new();
        let service = Arc::new(ComputerService::new());
        let first = service
            .request(&fixture.paths, "status", json!({}), None)
            .await
            .unwrap();
        for key in first["env"].as_array().unwrap() {
            assert!(matches!(
                key.as_str().unwrap(),
                "HOME"
                    | "USER"
                    | "LOGNAME"
                    | "TMPDIR"
                    | "LANG"
                    | "LC_ALL"
                    | "PATH"
                    | "NODE_NO_WARNINGS"
                    // Added by macOS itself, even when the parent passes a cleared environment.
                    | "__CF_USER_TEXT_ENCODING"
                    | "USERPROFILE" | "HOMEDRIVE" | "HOMEPATH" | "APPDATA" | "LOCALAPPDATA"
                    | "TEMP" | "TMP" | "COMSPEC" | "SystemRoot" | "SYSTEMROOT" | "WINDIR"
                    | "PATHEXT" | "ProgramFiles" | "ProgramFiles(x86)" | "ProgramW6432" | "SHELL"
            ));
        }
        service.stop().await;
        let second = service
            .request(&fixture.paths, "status", json!({}), None)
            .await
            .unwrap();
        assert_ne!(first["pid"], second["pid"]);
        service.stop().await;
        assert!(service.child.lock().await.is_none());
        assert!(service.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn stopping_an_inflight_request_rejects_it_and_reaps_the_worker() {
        let fixture = Fixture::new();
        let service = Arc::new(ComputerService::new());
        service.begin("cancelled");
        let running = Arc::clone(&service);
        let paths = fixture.paths.clone();
        let request = tokio::spawn(async move {
            running
                .request(&paths, "hold", json!({}), Some("cancelled"))
                .await
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            while service.pending.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        service.revoke("cancelled");
        service.stop().await;
        assert!(request.await.unwrap().is_err());
        assert!(service.child.lock().await.is_none());
        assert!(service.stdin.lock().await.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_cleans_only_the_registered_private_broker_group() {
        let fixture = Fixture::new();
        let service = Arc::new(ComputerService::new());
        let result = service
            .request(&fixture.paths, "broker", json!({}), None)
            .await
            .unwrap();
        let pid = result["broker"].as_u64().unwrap() as u32;
        assert!(service.brokers.lock().unwrap().contains_key(&pid));
        service.stop().await;
        tokio::time::timeout(Duration::from_secs(5), async {
            while unsafe { libc::kill(pid as i32, 0) } == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(service.brokers.lock().unwrap().is_empty());
    }
}
