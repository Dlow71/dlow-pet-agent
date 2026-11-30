use crate::AppState;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::{collections::HashMap, io::{Read, Write}, sync::{Arc,Mutex}};
use tauri::{ipc::Channel, State};

struct TerminalProcess {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}
impl Drop for TerminalProcess { fn drop(&mut self) { let _ = self.killer.kill(); } }

#[derive(Default)]
pub struct Terminals { processes: Mutex<HashMap<String, TerminalProcess>> }
impl Terminals { pub fn close_all(&self) { self.processes.lock().unwrap().clear(); } }

#[derive(Clone, Serialize)]
#[serde(tag="type",rename_all="camelCase")]
pub enum TerminalEvent { Output { data: Vec<u8> }, Exited { success: bool } }

fn size(cols:u16,rows:u16) -> PtySize { PtySize { rows:rows.clamp(2,200), cols:cols.clamp(10,400), pixel_width:0,pixel_height:0 } }

#[tauri::command]
pub fn terminal_open(state:State<Arc<AppState>>, session_id:String, cols:u16, rows:u16, events:Channel<TerminalEvent>) -> Result<String,String> {
    state.ensure_not_updating()?;
    let workspace=state.workspace(&session_id)?;
    let cwd=workspace["root"].as_str().map(std::path::PathBuf::from).unwrap_or_else(||state.data_dir.join("workspace"));
    std::fs::create_dir_all(&cwd).map_err(|_|"Cannot open the terminal folder")?;
    let mut terminals=state.terminals.processes.lock().unwrap();
    if terminals.len()>=4 { return Err("Close a terminal before opening another".into()); }
    let pair=native_pty_system().openpty(size(cols,rows)).map_err(|e|e.to_string())?;
    #[cfg(target_os="windows")]
    let shell=std::env::var("COMSPEC").unwrap_or_else(|_|"C:\\Windows\\System32\\cmd.exe".into());
    #[cfg(not(target_os="windows"))]
    let shell=std::env::var("SHELL").unwrap_or_else(|_|"/bin/zsh".into());
    let mut command=CommandBuilder::new(shell);
    #[cfg(target_os="windows")]
    command.args(["/Q","/K","chcp 65001 >nul"]);
    #[cfg(not(target_os="windows"))]
    command.arg("-l");
    command.cwd(cwd);
    command.env("TERM","xterm-256color");
    let mut child=pair.slave.spawn_command(command).map_err(|e|e.to_string())?;
    drop(pair.slave);
    let mut reader=pair.master.try_clone_reader().map_err(|e|e.to_string())?;
    let writer=pair.master.take_writer().map_err(|e|e.to_string())?;
    let id=uuid::Uuid::new_v4().to_string();
    terminals.insert(id.clone(),TerminalProcess { master:pair.master,writer,killer:child.clone_killer() });
    let owner=Arc::clone(&state.terminals);
    let process_id=id.clone();
    let output_events=events.clone();
    std::thread::spawn(move || {
        let mut buffer=[0u8;8192];
        while let Ok(count)=reader.read(&mut buffer) {
            if count==0 { break; }
            if output_events.send(TerminalEvent::Output{data:buffer[..count].to_vec()}).is_err() { break; }
        }
        // Removing the owner kills the shell if the consuming window has disappeared.
        owner.processes.lock().unwrap().remove(&process_id);
    });
    let owner=Arc::clone(&state.terminals);
    let process_id=id.clone();
    std::thread::spawn(move || {
        // ConPTY can keep its output pipe open while the master is alive. Reap the
        // child independently so shell exit closes the master without waiting for EOF.
        let success=child.wait().map(|s|s.success()).unwrap_or(false);
        owner.processes.lock().unwrap().remove(&process_id);
        let _=events.send(TerminalEvent::Exited{success});
    });
    Ok(id)
}

#[tauri::command]
pub fn terminal_write(state:State<Arc<AppState>>, id:String, data:String) -> Result<(),String> {
    if data.len()>65536 { return Err("Terminal input is too large".into()); }
    let mut all=state.terminals.processes.lock().unwrap();
    let terminal=all.get_mut(&id).ok_or("Terminal is closed")?;
    terminal.writer.write_all(data.as_bytes()).and_then(|_|terminal.writer.flush()).map_err(|e|e.to_string())
}
#[tauri::command]
pub fn terminal_resize(state:State<Arc<AppState>>, id:String, cols:u16, rows:u16) -> Result<(),String> {
    let all=state.terminals.processes.lock().unwrap();
    all.get(&id).ok_or("Terminal is closed")?.master.resize(size(cols,rows)).map_err(|e|e.to_string())
}
#[tauri::command]
pub fn terminal_close(state:State<Arc<AppState>>, id:String) { state.terminals.processes.lock().unwrap().remove(&id); }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_terminal_accepts_input_and_returns_real_shell_output() {
        let pair=native_pty_system().openpty(size(80,24)).unwrap();
        #[cfg(target_os="windows")]
        let mut command=CommandBuilder::new("C:\\Windows\\System32\\cmd.exe");
        #[cfg(not(target_os="windows"))]
        let mut command=CommandBuilder::new("/bin/sh");
        #[cfg(target_os="windows")]
        command.args(["/Q"]);
        let mut child=pair.slave.spawn_command(command).unwrap();
        drop(pair.slave);
        let mut reader=pair.master.try_clone_reader().unwrap();
        let mut writer=pair.master.take_writer().unwrap();
        #[cfg(target_os="windows")]
        writer.write_all(b"set DLOW_PTY=READY\r\necho DLOW_%DLOW_PTY%\r\n").unwrap();
        #[cfg(not(target_os="windows"))]
        writer.write_all(b"DLOW_PTY=READY\necho DLOW_${DLOW_PTY}\n").unwrap();
        writer.flush().unwrap();
        let (sender,receiver)=std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buffer=[0u8;4096];
            while let Ok(count)=reader.read(&mut buffer) {
                if count==0 { break; }
                if sender.send(buffer[..count].to_vec()).is_err() { break; }
            }
        });
        let deadline=std::time::Instant::now()+std::time::Duration::from_secs(10);
        let mut output=String::new();
        while let Some(remaining)=deadline.checked_duration_since(std::time::Instant::now()) {
            let Ok(bytes)=receiver.recv_timeout(remaining) else { break; };
            output.push_str(&String::from_utf8_lossy(&bytes));
            // xterm answers this automatically in the product. ConPTY's initial
            // cursor query also needs a response in this headless PTY test.
            if output.ends_with("\x1b[6n") {
                writer.write_all(b"\x1b[1;1R").unwrap(); writer.flush().unwrap();
            }
            if output.contains("DLOW_READY") { break; }
        }
        let _=child.kill(); let _=child.wait();
        drop(writer); drop(pair.master);
        assert!(output.contains("DLOW_READY"),"The shell must compute and print the marker, not merely echo input: {output:?}");
    }
}
