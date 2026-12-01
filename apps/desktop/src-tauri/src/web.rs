use crate::AppState;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Arc};
use tauri::{AppHandle, State, Url};
use tauri_plugin_opener::OpenerExt;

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
pub async fn browser_preview(state: State<'_, Arc<AppState>>, source: Option<String>) -> Result<Value, String> {
    let status = state.runtime.status.lock().unwrap().state.clone();
    if !matches!(status.as_str(), "ready" | "busy") { return Ok(Value::Null); }
    state.runtime.request("browser_preview", json!({"source":browser_source(source.as_deref())?})).await
}

fn browser_source(source: Option<&str>) -> Result<&str, String> {
    match source.unwrap_or("assistant") {
        "user" => Ok("user"),
        "assistant" => Ok("assistant"),
        _ => Err("Unknown browser source".into()),
    }
}

enum LinkTarget { Website(Url), Document(PathBuf) }

// Only explicit user gestures reach this resolver. Remote pages have no desktop bridge.
fn resolve_link(root: &Path, href: &str) -> Result<LinkTarget, String> {
    let href = href.trim();
    if href.is_empty() || href.len() > 8192 || href.chars().any(char::is_control) {
        return Err("Enter a website address or a local document path".into());
    }
    if href.starts_with("//") || href.starts_with("\\\\") {
        return Err("Network file paths are not supported".into());
    }
    // Accept what people actually type into an address bar, including LAN services.
    if !href.contains("://") && !href.contains('\\') {
        let authority=href.split(['/', '?', '#']).next().unwrap_or("");
        let host=authority.split(':').next().unwrap_or("");
        let local_document=root.join(href).exists() || ["html","htm","pdf","md","txt","json","svg","png","jpg","csv","docx","xlsx","pptx","exe","dll","bat","cmd","ps1","sh"].iter().any(|ext|authority.to_ascii_lowercase().ends_with(&format!(".{ext}")));
        let local=host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok() || authority.starts_with('[');
        let port=authority.rsplit_once(':').is_some_and(|(host,port)|host.len()>1 && !port.is_empty() && port.chars().all(|c|c.is_ascii_digit()));
        if !local_document && !authority.contains(' ') && (local || port || (host.contains('.') && !host.starts_with('.'))) {
            let url=Url::parse(&format!("{}://{href}",if local || port {"http"}else{"https"})).map_err(|_|"Invalid website address")?;
            if url.host_str().is_some() && url.username().is_empty() && url.password().is_none(){return Ok(LinkTarget::Website(url));}
        }
    }
    if let Ok(url) = Url::parse(href) {
        if matches!(url.scheme(), "https" | "http") {
            if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
                return Err("Use an HTTP(S) URL without embedded credentials".into());
            }
            return Ok(LinkTarget::Website(url));
        }
    }
    let normalized = href.replace('\\', "/");
    let drive = normalized.as_bytes().get(1) == Some(&b':')
        && normalized.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && normalized.as_bytes().get(2) == Some(&b'/');
    let file_url = if drive {
        Url::parse(&format!("file:///{normalized}"))
    } else if href.to_ascii_lowercase().starts_with("file:") {
        Url::parse(href)
    } else {
        if href.split('/').next().unwrap_or("").contains(':') {
            return Err("Only websites and local documents can be opened".into());
        }
        Url::from_directory_path(root)
            .map_err(|_| "Cannot resolve the conversation folder")?
            .join(href)
    }.map_err(|_| "Invalid document path")?;
    if file_url.host_str().is_some_and(|host| !host.is_empty() && host != "localhost") {
        return Err("Network file paths are not supported".into());
    }
    let path = file_url.to_file_path().map_err(|_| "Invalid local document path")?;
    let root = std::fs::canonicalize(root).map_err(|_| "Cannot access the conversation folder")?;
    let path = std::fs::canonicalize(path).map_err(|_| "File not found. Check the generated file path.")?;
    if !path.starts_with(&root) {
        return Err("This file is outside the conversation folder. Open its project first.".into());
    }
    if !path.is_file() { return Err("Choose a document, not a folder".into()); }
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(extension.as_str(), "html" | "htm" | "pdf" | "txt" | "md" | "csv" | "json" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "docx" | "xlsx" | "pptx") {
        return Err("This file type cannot be opened from a conversation".into());
    }
    Ok(LinkTarget::Document(path))
}

#[tauri::command]
pub async fn open_chat_link(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    session_id: String,
    href: String,
    external: Option<bool>,
    replace: Option<bool>,
) -> Result<Value, String> {
    let workspace = state.workspace(&session_id)?;
    let root = workspace["root"].as_str().map(PathBuf::from)
        .unwrap_or_else(|| state.data_dir.join("agent-workspace"));
    let target = resolve_link(&root, &href)?;
    let url = match target {
        LinkTarget::Website(url) => {
            if external.unwrap_or(false) {
                app.opener().open_url(url.as_str(), None::<&str>).map_err(|_| "Cannot open the system browser")?;
                return Ok(json!({"kind":"external"}));
            }
            url
        }
        LinkTarget::Document(path) => {
            let html = path.extension().and_then(|value| value.to_str())
                .is_some_and(|value| value.eq_ignore_ascii_case("html") || value.eq_ignore_ascii_case("htm"));
            if external.unwrap_or(false) || !html {
                app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|_| "Cannot open this document with its default application")?;
                return Ok(json!({"kind":"external"}));
            }
            Url::from_file_path(path).map_err(|_| "Invalid local document path")?
        }
    };
    state.ensure_not_updating()?;
    state.browser.open(&app,url,root,replace.unwrap_or(false)).await
}

#[tauri::command]
pub async fn browser_interact(state: State<'_, Arc<AppState>>, input: Value) -> Result<Value, String> {
    state.ensure_not_updating()?;
    if !matches!(input["action"].as_str(), Some("click" | "scroll" | "text" | "key" | "back" | "forward" | "reload" | "resize")) {
        return Err("Unsupported browser action".into());
    }
    state.runtime.request("ui_browser_interact", input).await
}

#[tauri::command]
pub async fn show_browser(state: State<'_, Arc<AppState>>, source: Option<String>) -> Result<(), String> {
    state.runtime.request("ui_browser_show", json!({"source":browser_source(source.as_deref())?})).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_links_resolve_unicode_and_reject_missing_unsafe_or_escaped_files() {
        let root = std::env::temp_dir().join(format!("dlow-links-{}", uuid::Uuid::new_v4()));
        let folder = root.join("中文 space");
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("page.html");
        std::fs::write(&file, "<!doctype html><title>Real file</title>").unwrap();
        for href in ["中文%20space/page.html".to_string(), Url::from_file_path(&file).unwrap().to_string(), file.to_string_lossy().into_owned()] {
            assert!(matches!(resolve_link(&root, &href).unwrap(), LinkTarget::Document(_)));
        }
        for href in ["missing.html", "javascript:alert(1)", "data:text/html,hello", "ms-msdt:payload", "https://user:secret@example.org", "file://server/share.html", "//server/share.html"] {
            assert!(resolve_link(&root, href).is_err(), "{href}");
        }
        std::fs::write(root.join("program.exe"), "not executable").unwrap();
        assert!(resolve_link(&root, "program.exe").is_err());
        assert!(resolve_link(&folder, "../program.exe").is_err());
        assert!(matches!(resolve_link(&root, "https://example.org/path?q=1").unwrap(), LinkTarget::Website(_)));
        for (input,expected) in [("localhost:3000","http://localhost:3000/"),("127.0.0.1:5173/test","http://127.0.0.1:5173/test"),("192.168.1.58:9080","http://192.168.1.58:9080/"),("example.org/test","https://example.org/test"),("[::1]:3000","http://[::1]:3000/")] {
            let LinkTarget::Website(url)=resolve_link(&root,input).unwrap() else {panic!("{input}");};assert_eq!(url.as_str(),expected);
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
