//! Native process environment and ownership, shared by both private workers.
use std::ffi::OsString;

/// Tauri returns verbatim Windows paths; Node 22 cannot resolve a main script
/// such as \\?\C:\app\runtime.mjs. Simplify paths at the process boundary only.
pub fn worker_path(path: &std::path::Path) -> std::path::PathBuf {
    #[cfg(windows)]
    { dunce::simplified(path).to_path_buf() }
    #[cfg(not(windows))]
    { path.to_path_buf() }
}

pub fn worker_environment() -> Vec<(&'static str, OsString)> {
    ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL",
     "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
     "TEMP", "TMP", "COMSPEC", "SystemRoot", "WINDIR", "PATHEXT",
     "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
        .into_iter()
        .filter_map(|name| std::env::var_os(name).map(|value| (name, value)))
        .collect()
}

/// Closing a Windows job kills only descendants of our worker, even after a crash.
/// No shared user browser or official Computer Use service is assigned to this job.
#[derive(Default)]
pub struct ProcessTree {
    #[cfg(windows)]
    handle: isize,
}

impl ProcessTree {
    pub fn attach(pid: u32) -> Result<Self, String> {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::{
                Foundation::CloseHandle,
                System::{JobObjects::*, Threading::*},
            };
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() { return Err("Cannot create the private worker job".into()); }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32);
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            let assigned = configured != 0 && !process.is_null() && AssignProcessToJobObject(job, process) != 0;
            if !process.is_null() { CloseHandle(process); }
            if !assigned { CloseHandle(job); return Err("Cannot own the private worker process tree".into()); }
            Ok(Self { handle: job as isize })
        }
        #[cfg(not(windows))]
        { let _ = pid; Ok(Self::default()) }
    }
}

#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        if self.handle != 0 {
            unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle as _); }
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::os::windows::process::CommandExt;

    #[test]
    fn closing_job_terminates_only_the_owned_worker() {
        let node = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/node.exe");
        let mut child = Command::new(node).args(["-e", "setInterval(()=>{},1000)"])
            .creation_flags(0x08000000).stdin(Stdio::null()).stdout(Stdio::null()).spawn().unwrap();
        let job = ProcessTree::attach(child.id()).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        drop(job);
        // Windows terminates a job with exit code zero; liveness is the invariant.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if child.try_wait().unwrap().is_some() { break; }
            assert!(std::time::Instant::now() < deadline, "Owned worker survived job close");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
}
