use crate::{store::Store, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

pub fn full(settings: &Value) -> bool {
    settings["accessMode"] == "full"
}

pub fn normalize(settings: &mut Value, previous: &Value) -> Result<(), String> {
    let mode = settings.get("accessMode").filter(|value| !value.is_null())
        .or_else(|| previous.get("accessMode")).and_then(Value::as_str);
    if settings.get("accessMode").is_some_and(|value| !value.is_null() && !value.is_string()) {
        return Err("Unsupported access mode".into());
    }
    let mode = mode.unwrap_or("default");
    if !matches!(mode, "default" | "full") {
        return Err("Unsupported access mode".into());
    }
    settings["accessMode"] = json!(mode);
    Ok(())
}

fn persist(store: &Store, mut settings: Value, mode: &str) -> Result<(), String> {
    settings["accessMode"] = json!(mode);
    normalize(&mut settings, &Value::Null)?;
    store.set("settings", &settings.to_string())
}

pub fn preserve_mode(settings: &mut Value, previous: &Value) -> Result<(), String> {
    normalize(settings, previous)?;
    // Only set_access_mode changes permissions. A stale model/settings form must not revert them.
    settings["accessMode"] = previous["accessMode"].clone();
    normalize(settings, &Value::Null)
}

#[tauri::command]
pub async fn set_access_mode(app: AppHandle, state: State<'_, Arc<AppState>>, mode: String) -> Result<(), String> {
    let _admission = state.admission.lock().await;
    state.ensure_not_updating()?;
    if state.is_busy() {
        return Err("Wait for the current task before changing access mode".into());
    }
    let settings = state.settings()?;
    persist(&state.store.lock().unwrap(), settings, &mode)?;
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_defaults_and_settings_saves_preserve_explicit_access() {
        let mut settings = json!({});
        normalize(&mut settings, &Value::Null).unwrap();
        assert_eq!(settings["accessMode"], "default");
        normalize(&mut json!({"accessMode":42}), &Value::Null).unwrap_err();
        normalize(&mut json!({"accessMode":"unknown"}), &Value::Null).unwrap_err();
        let mut saved = json!({});
        normalize(&mut saved, &json!({"accessMode":"full"})).unwrap();
        assert!(full(&saved));
        let mut stale_form = json!({"accessMode":"default"});
        preserve_mode(&mut stale_form, &saved).unwrap();
        assert!(full(&stale_form));
    }

    #[test]
    fn access_persists_without_changing_original_tool_settings() {
        let store = Store::open(std::path::Path::new(":memory:")).unwrap();
        let original = json!({"provider":{"model":"example"},"capabilities":{"local":false,"computer":false}});
        persist(&store, original.clone(), "full").unwrap();
        let enabled: Value = serde_json::from_str(&store.get("settings").unwrap().unwrap()).unwrap();
        assert!(full(&enabled));
        assert_eq!(enabled["capabilities"], original["capabilities"]);
        persist(&store, enabled, "default").unwrap();
        let restored: Value = serde_json::from_str(&store.get("settings").unwrap().unwrap()).unwrap();
        assert!(!full(&restored));
        assert_eq!(restored["capabilities"], original["capabilities"]);
        assert_eq!(restored["provider"], original["provider"]);
        assert!(persist(&store, restored.clone(), "invalid").is_err());
        assert_eq!(store.get("settings").unwrap().unwrap(), restored.to_string());
    }

    #[test]
    fn full_access_overrides_local_and_project_command_flags_without_mutating_them() {
        let mut settings = json!({"capabilities":{"local":false}});
        let workspace = json!({"root":"project", "commands":false});
        assert!(!crate::skills::commands_allowed(&settings, &workspace));
        assert!(!crate::skills::commands_allowed(&settings, &Value::Null));
        settings["accessMode"] = json!("full");
        assert!(crate::skills::commands_allowed(&settings, &workspace));
        assert!(crate::skills::commands_allowed(&settings, &Value::Null));
        settings["accessMode"] = json!("default");
        assert!(!crate::skills::commands_allowed(&settings, &workspace));
        assert!(!crate::skills::commands_allowed(&settings, &Value::Null));
        assert_eq!(workspace["commands"], false);
        assert_eq!(settings["capabilities"]["local"], false);
    }
}
