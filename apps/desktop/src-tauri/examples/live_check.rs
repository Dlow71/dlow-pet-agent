//! Opt-in developer integration check. Credentials arrive on stdin, never argv or files.
use dlow_pet_agent_lib::{now_ms, store::Store};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use uuid::Uuid;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().read_line(&mut input)?;
    let configuration: Value = serde_json::from_str(&input)?;
    let api_key = configuration["apiKey"].as_str().ok_or("Missing API key")?;
    if configuration["saveCredential"] == true {
        keyring::Entry::new("com.dlow.pet-agent", "model-provider")?.set_password(api_key)?;
        println!(
            "{}",
            json!({"phase":"credential-saved","location":"macOS Keychain"})
        );
    }
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let directory = root.join(".local").join(format!("live-{}", Uuid::new_v4()));
    std::fs::create_dir_all(directory.join("sessions"))?;
    let mut store = Store::open(&directory.join("host.sqlite"))?;
    let mut child = Command::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/node"))
        .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/runtime.mjs"))
        .arg(directory.join("sessions"))
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut child_input = child.stdin.take().ok_or("Missing child input")?;
    let mut output = BufReader::new(child.stdout.take().ok_or("Missing child output")?);
    let session_id = Uuid::new_v4().to_string();
    let start = Instant::now();
    let mut deltas = 0;
    let mut tool_calls = 0;
    for (turn, prompt) in [
        "请调用提醒工具，在20秒后提醒我：桌宠M0联调。创建成功后简短说明。",
        "刚才我让你提醒的内容是什么？请只回答提醒内容，不要再次创建提醒。",
    ]
    .iter()
    .enumerate()
    {
        let run_id = Uuid::new_v4().to_string();
        writeln!(
            child_input,
            "{}",
            json!({"id":Uuid::new_v4().to_string(),"method":"submit","params":{
            "sessionId":session_id,"requestId":run_id,"message":prompt,"apiKey":api_key,
            "baseUrl":configuration["baseUrl"],"model":configuration["model"]}})
        )?;
        child_input.flush()?;
        loop {
            let mut line = String::new();
            if output.read_line(&mut line)? == 0 {
                return Err("Runtime exited before task completion".into());
            }
            let message: Value = serde_json::from_str(&line)?;
            match message["kind"].as_str() {
                Some("tool") => {
                    tool_calls += 1;
                    let result = store.execute_tool(&message, now_ms());
                    let reply = match result {
                        Ok(result) => {
                            json!({"kind":"tool-result","id":message["id"],"ok":true,"result":result})
                        }
                        Err(error) => {
                            json!({"kind":"tool-result","id":message["id"],"ok":false,"error":error})
                        }
                    };
                    writeln!(child_input, "{reply}")?;
                    child_input.flush()?;
                }
                Some("response") if message["ok"] == false => {
                    return Err(message["error"]
                        .as_str()
                        .unwrap_or("Runtime rejected the request")
                        .to_string()
                        .into())
                }
                Some("event") => match message["event"]["type"].as_str() {
                    Some("message.delta") => deltas += 1,
                    Some("run.completed") => break,
                    Some("run.failed" | "run.cancelled") => {
                        return Err(message["event"]["payload"]["error"]
                            .as_str()
                            .unwrap_or("Model task failed")
                            .to_string()
                            .into())
                    }
                    _ => {}
                },
                _ => {}
            }
        }
        println!(
            "{}",
            json!({"phase":"turn-completed","turn":turn+1,"elapsedMs":start.elapsed().as_millis()})
        );
    }
    let reminders = store.reminders()?;
    if reminders.len() != 1 || tool_calls == 0 || deltas == 0 {
        return Err("Live reminder or streaming invariant failed".into());
    }
    let transcript = std::fs::read_to_string(
        directory
            .join("sessions")
            .join(format!("{session_id}.json")),
    )?;
    if transcript.contains(api_key) {
        return Err("Credential leaked into a transcript".into());
    }
    let document: Value = serde_json::from_str(&transcript)?;
    let continued = document["messages"]
        .as_array()
        .and_then(|messages| messages.last())
        .and_then(|message| message["text"].as_str())
        .is_some_and(|text| text.contains("M0"));
    if !continued {
        return Err("Follow-up did not retain the shared conversation context".into());
    }
    writeln!(
        child_input,
        "{}",
        json!({"id":"shutdown","method":"shutdown","params":{}})
    )?;
    child_input.flush()?;
    if !child.wait()?.success() {
        return Err("Runtime did not exit cleanly".into());
    }
    println!(
        "{}",
        json!({"phase":"runtime-stopped","waitingForReminder":true})
    );
    while reminders[0].due_at > now_ms() {
        std::thread::sleep(Duration::from_millis(
            (reminders[0].due_at - now_ms()).clamp(1, 1000) as u64,
        ));
    }
    let due = store.claim_due(now_ms())?;
    if due.len() != 1 || !store.claim_due(now_ms())?.is_empty() {
        return Err("Reminder delivery deduplication failed".into());
    }
    let result = json!({"passed":true,"streamDeltas":deltas,"toolCalls":tool_calls,"reminderCount":reminders.len(),
        "sharedContext":continued,"runtimeExited":true,"reminderDueAfterRuntimeExit":true,"credentialInTranscript":false,
        "elapsedMs":start.elapsed().as_millis(),"dataDirectory":directory});
    std::fs::write(
        root.join(".local/live-check-result.json"),
        serde_json::to_vec_pretty(&result)?,
    )?;
    println!("{result}");
    Ok(())
}
