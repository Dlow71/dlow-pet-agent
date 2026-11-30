use crate::{AppState, RunSnapshot};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

fn string(args: &Value, key: &str) -> Result<String, String> {
    args[key]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("Missing {key}"))
}

/// Fixed product commands only. This is never a generic Tauri or operating-system invocation bridge.
pub async fn dispatch(app: &AppHandle, method: &str, args: Value) -> Result<Value, String> {
    let state = app.state::<Arc<AppState>>();
    match method {
        "get_snapshot" => state.snapshot(),
        "refresh_skills" => crate::skills::refresh_skills(app.clone(), state).await,
        "choose_skill" => {
            crate::skills::choose_skill(app.clone(), state, string(&args, "kind")?).await
        }
        "skill_action" => {
            crate::skills::skill_action(
                app.clone(),
                state,
                string(&args, "id")?,
                string(&args, "action")?,
                args["mode"].as_str().map(str::to_string),
            )
            .await
        }
        "save_settings" => {
            crate::save_settings(
                app.clone(),
                state,
                args["settings"].clone(),
                args["apiKey"].as_str().map(str::to_string),
            )?;
            Ok(Value::Null)
        }
        "test_connection" => crate::test_connection(state).await,
        "inspect_computer_use" => crate::computer::inspect_computer_use(app.clone(), state).await,
        "choose_workspace" => {
            crate::workspace::choose_workspace(
                app.clone(),
                state,
                args["sessionId"].as_str().map(str::to_owned),
            )
            .await
        }
        "configure_workspace" => {
            crate::workspace::configure_workspace(
                app.clone(),
                state,
                string(&args, "sessionId")?,
                args["commands"]
                    .as_bool()
                    .ok_or("Missing command permission")?,
                args["close"].as_bool(),
            )
            .await?;
            Ok(Value::Null)
        }
        "workspace_action" => {
            crate::workspace::workspace_action(
                app.clone(),
                state,
                string(&args, "sessionId")?,
                string(&args, "action")?,
                args["args"].clone(),
            )
            .await
        }
        "lease" => {
            *state.runtime.last_activity.lock().unwrap() = crate::now_ms();
            Ok(json!({"active":true}))
        }
        "create_session" => Ok(json!(crate::create_session(
            app.clone(),
            state,
            args["workspaceId"].as_str().map(str::to_owned)
        )?)),
        "select_workspace" => {
            crate::workspace::select_workspace(
                app.clone(),
                state,
                string(&args, "sessionId")?,
                args["workspaceId"].as_str().map(str::to_owned),
            )
            .await?;
            Ok(Value::Null)
        }
        "select_session" => {
            crate::select_session(app.clone(), state, string(&args, "id")?)?;
            Ok(Value::Null)
        }
        "set_session_archived" => {
            crate::set_session_archived(
                app.clone(),
                state,
                string(&args, "id")?,
                args["archived"].as_bool().ok_or("Missing archive state")?,
            )
            .await?;
            Ok(Value::Null)
        }
        "send_message" => {
            let ids = args["attachmentIds"].as_array().map(|ids| {
                ids.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            });
            let result: RunSnapshot = crate::send_message(
                app.clone(),
                state,
                string(&args, "sessionId")?,
                string(&args, "message")?,
                string(&args, "requestId")?,
                ids,
            )
            .await?;
            Ok(json!(result))
        }
        "cancel_run" => {
            crate::cancel_run(state).await?;
            Ok(Value::Null)
        }
        "create_reminder" => Ok(json!(crate::create_reminder(
            app.clone(),
            state,
            string(&args, "title")?,
            args["dueAt"].as_i64().ok_or("Invalid reminder date")?,
            string(&args, "operationId")?
        )?)),
        "update_reminder" => {
            crate::update_reminder(
                app.clone(),
                state,
                string(&args, "id")?,
                args["revision"]
                    .as_i64()
                    .ok_or("Missing reminder revision")?,
                string(&args, "action")?,
            )?;
            Ok(Value::Null)
        }
        "resolve_approval" => {
            crate::capabilities::resolve_approval(
                app.clone(),
                state,
                string(&args, "id")?,
                args["allow"].as_bool().ok_or("Missing approval decision")?,
            )?;
            Ok(Value::Null)
        }
        "upload_asset" => Ok(json!(crate::capabilities::upload_asset(
            app.clone(),
            state,
            string(&args, "sessionId")?,
            string(&args, "name")?,
            string(&args, "dataBase64")?
        )?)),
        "preview_asset" => {
            crate::capabilities::preview_asset(
                app.clone(),
                state,
                string(&args, "id")?,
                args["cursor"].as_u64(),
            )
            .await
        }
        "export_asset" => Ok(json!(
            crate::capabilities::export_asset(app.clone(), state, string(&args, "id")?).await?
        )),
        "open_asset" => {
            crate::capabilities::open_asset(app.clone(), state, string(&args, "id")?)?;
            Ok(Value::Null)
        }
        "get_transcript" => get_transcript(state, string(&args, "sessionId")?),
        "account_login" => Ok(json!(
            crate::account::account_login(
                app.clone(),
                state,
                string(&args, "baseUrl")?,
                string(&args, "username")?,
                string(&args, "password")?
            )
            .await?
        )),
        "account_verify" => Ok(json!(
            crate::account::account_verify(app.clone(), state, string(&args, "code")?).await?
        )),
        "account_connect" => Ok(json!(
            crate::account::account_connect(
                app.clone(),
                state,
                string(&args, "baseUrl")?,
                args["userId"].as_i64().ok_or("Missing user ID")?,
                string(&args, "accessToken")?
            )
            .await?
        )),
        "provider_usage" => crate::account::provider_usage(state).await,
        "account_refresh" => Ok(json!(
            crate::account::account_refresh(app.clone(), state).await?
        )),
        "account_logout" => {
            crate::account::account_logout(app.clone(), state).await?;
            Ok(Value::Null)
        }
        _ => Err("This action is not available to the web workbench".into()),
    }
}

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
pub async fn open_web_workbench(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    crate::runtime::Runtime::ensure(&state, &app).await?;
    let result = state.runtime.request("workbench_open", json!({})).await?;
    let url = result["url"]
        .as_str()
        .ok_or("The web workbench did not return an opening link")?;
    let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid local workbench link")?;
    if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
        return Err("Invalid local workbench origin".into());
    }
    *state.runtime.last_activity.lock().unwrap() = crate::now_ms();
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "Cannot open the system browser".into())
}
