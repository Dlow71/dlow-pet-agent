use crate::AppState;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub fn get_transcript(state: State<Arc<AppState>>, session_id: String) -> Result<Value, String> {
    uuid::Uuid::parse_str(&session_id).map_err(|_| "Invalid conversation ID")?;
    let path = state
        .data_dir
        .join("sessions")
        .join(format!("{session_id}.json"));
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let document: Value =
                serde_json::from_str(&text).map_err(|_| "Conversation file is damaged")?;
            Ok(document["agentMessages"]
                .as_array()
                .map(|messages| {
                    messages
                        .iter()
                        .filter(|message| message["role"] != "system")
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .map(Value::Array)
                .unwrap_or(json!([])))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(json!([])),
        Err(_) => Err("Cannot read this conversation".into()),
    }
}


#[tauri::command]
pub async fn browser_preview(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    if state.settings()?["capabilities"]["browser"] == false { return Ok(Value::Null); }
    let status = state.runtime.status.lock().unwrap().state.clone();
    if !matches!(status.as_str(), "ready" | "busy") { return Ok(Value::Null); }
    state.runtime.request("browser_preview", json!({})).await
}
