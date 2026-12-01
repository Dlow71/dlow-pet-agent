use crate::{AppState,runtime::Runtime};
use serde_json::{json,Value};
use std::sync::Arc;
use tauri::{AppHandle,State};

#[tauri::command]
pub async fn side_chat_open(app:AppHandle,state:State<'_,Arc<AppState>>,session_id:String)->Result<Value,String>{
    let _admission=state.admission.lock().await;
    state.ensure_not_updating()?;
    uuid::Uuid::parse_str(&session_id).map_err(|_|"Invalid session ID")?;
    state.workspace(&session_id)?;
    Runtime::ensure(&state,&app).await?;
    let value=state.runtime.request("side_chat_open",json!({"sessionId":session_id})).await?;
    *state.side_chat.lock().unwrap()=Some((value["id"].as_str().ok_or("Temporary chat could not start")?.into(),false));
    Ok(value)
}

#[tauri::command]
pub async fn side_chat_action(state:State<'_,Arc<AppState>>,id:String,action:String,message:Option<String>,request_id:Option<String>)->Result<Value,String>{
    let _admission=state.admission.lock().await;
    if action=="close" && !state.side_chat.lock().unwrap().as_ref().is_some_and(|(current,_)|current==&id){return Ok(Value::Null);}
    if !state.side_chat.lock().unwrap().as_ref().is_some_and(|(current,_)|current==&id){return Err("Temporary chat has closed. Open a new one.".into());}
    match action.as_str(){
        "state"=>state.runtime.request("side_chat_state",json!({"id":id})).await,
        "close"|"cancel"=>{
            let result=state.runtime.request(&format!("side_chat_{action}"),json!({"id":id})).await;
            if action=="close"{*state.side_chat.lock().unwrap()=None;}else if let Some((_,running))=state.side_chat.lock().unwrap().as_mut(){*running=false;}
            result
        },
        "send"=>{
            state.ensure_not_updating()?;
            let message=message.unwrap_or_default();
            if message.trim().is_empty() || message.chars().count()>16000{return Err("Message must contain 1–16000 characters".into());}
            let request_id=request_id.ok_or("Invalid request ID")?;uuid::Uuid::parse_str(&request_id).map_err(|_|"Invalid request ID")?;
            let settings=state.settings()?;
            if settings["provider"]["enabled"]==false{return Err("Enable this provider in model settings first".into());}
            let key=state.credentials.load_provider(&settings["provider"])?;
            if let Some((_,running))=state.side_chat.lock().unwrap().as_mut(){*running=true;}
            let result=state.runtime.request("side_chat_submit",json!({"id":id,"message":message.trim(),"requestId":request_id,
                "provider":settings["provider"],"model":settings["provider"]["model"],"baseUrl":settings["provider"]["baseUrl"],"apiKey":key})).await;
            if result.is_err(){if let Some((_,running))=state.side_chat.lock().unwrap().as_mut(){*running=false;}}
            result
        },
        _=>Err("Unknown side chat action".into()),
    }
}
