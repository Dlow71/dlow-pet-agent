use serde_json::{json, Value};

pub const LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/// Upgrade metadata in memory. The legacy slot retains the original endpoint-bound key.
pub fn migrate(settings: &mut Value) {
    if !settings["modelProviders"].is_array() || settings["modelProviders"].as_array().is_some_and(Vec::is_empty) {
        let p = settings["provider"].clone();
        let name = if p["baseUrl"].as_str().unwrap_or("").contains("dlowapi.me") { "DLOWAPI" } else { "Custom provider" };
        settings["modelProviders"] = json!([{
            "id":"legacy", "name":name, "enabled":true, "baseUrl":p["baseUrl"],
            "api":p["api"].as_str().unwrap_or("openai-completions"),
            "keyStorage":p["keyStorage"].as_str().unwrap_or("system"), "hasApiKey":p["hasApiKey"],
            "models":[model(&p)]
        }]);
        settings["provider"]["providerId"] = json!("legacy");
        settings["provider"]["providerName"] = json!(name);
        settings["provider"]["enabled"] = json!(true);
    }
}

pub fn normalize_url(base: &str) -> Result<String, String> {
    let base = base.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(base).map_err(|_| "Invalid model base URL")?;
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if parsed.host_str().is_none() || (parsed.scheme() != "https" && !(parsed.scheme() == "http" && local)) {
        return Err("Use HTTPS, or HTTP for a local model service".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Model URL must not contain credentials, a query, or a fragment".into());
    }
    Ok(if parsed.path().is_empty() || parsed.path() == "/" { format!("{base}/v1") } else { base.to_owned() })
}

fn model(p: &Value) -> Value {
    json!({"id":p["model"], "name":p["name"], "maxTokens":p["maxTokens"].as_u64().unwrap_or(8192),
        "contextWindow":p["contextWindow"].as_u64().unwrap_or(131072),
        "reasoning":p["reasoning"].as_str().unwrap_or("off"), "reasoningLevels":p["reasoningLevels"],
        "temperature":p["temperature"], "vision":p["vision"].as_bool().unwrap_or(false),
        "autoCompact":p["autoCompact"].as_bool().unwrap_or(true),
        "maxTokensField":p["maxTokensField"].as_str().unwrap_or("max_tokens")})
}

pub fn validate_model(m: &Value) -> Result<Value, String> {
    let id = m["id"].as_str().map(str::trim).filter(|id| !id.is_empty() && id.len() <= 200).ok_or("Model ID is required")?;
    let output = m["maxTokens"].as_u64().unwrap_or(8192);
    let context = m["contextWindow"].as_u64().unwrap_or(131072);
    if !(256..=65536).contains(&output) || !(4096..=2000000).contains(&context) || output > context {
        return Err("Invalid model context or output token limit".into());
    }
    let level = m["reasoning"].as_str().unwrap_or("off");
    if !LEVELS.contains(&level) { return Err("Invalid reasoning level".into()); }
    if let Some(levels) = m["reasoningLevels"].as_array() {
        if levels.is_empty() || levels.len() > LEVELS.len() || levels.iter().any(|l| !l.as_str().is_some_and(|s| LEVELS.contains(&s))) || !levels.iter().any(|l| l == level) {
            return Err("Select supported reasoning levels including the default level".into());
        }
    }
    if !m["temperature"].is_null() && m["temperature"].as_f64().is_none_or(|n| !(0.0..=2.0).contains(&n)) {
        return Err("Temperature must be between 0 and 2".into());
    }
    let mut result = model(&json!({"model":id, "name":m["name"], "maxTokens":output,"contextWindow":context,
        "reasoning":level,"reasoningLevels":m["reasoningLevels"],"temperature":m["temperature"],"vision":m["vision"],"autoCompact":m["autoCompact"],"maxTokensField":m["maxTokensField"]}));
    result["name"] = json!(m["name"].as_str().unwrap_or(id).chars().take(200).collect::<String>());
    Ok(result)
}

/// Whitelist all persisted metadata; caller-supplied key hints are never trusted.
pub fn normalize(settings: &mut Value, previous: &Value) -> Result<(), String> {
    if !settings["modelProviders"].is_array() { settings["modelProviders"] = previous["modelProviders"].clone(); }
    let active = settings["provider"]["providerId"].as_str().unwrap_or("legacy").to_owned();
    let active_config = settings["provider"].clone();
    let input = settings["modelProviders"].as_array().ok_or("Provider list is required")?;
    if input.is_empty() || input.len() > 50 { return Err("Keep between 1 and 50 providers".into()); }
    let mut ids = std::collections::HashSet::new();
    let mut providers = Vec::new();
    for p in input {
        let id = p["id"].as_str().filter(|s| *s == "legacy" || uuid::Uuid::parse_str(s).is_ok()).ok_or("Invalid provider ID")?;
        if !ids.insert(id.to_owned()) { return Err("Duplicate provider ID".into()); }
        let name = p["name"].as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 100).ok_or("Provider name is required")?;
        let connection = if id == active { &active_config } else { p };
        let api = connection["api"].as_str().unwrap_or("openai-completions");
        if !matches!(api,"openai-completions"|"openai-responses"|"anthropic-messages") { return Err("Unsupported model API".into()); }
        let mode = connection["keyStorage"].as_str().unwrap_or("system");
        crate::credentials::ModelCredentials::validate_mode(mode)?;
        let source = p["models"].as_array().ok_or("Model list is required")?;
        if source.len() > 200 { return Err("At most 200 models per provider".into()); }
        let mut model_ids = std::collections::HashSet::new();
        let mut models = Vec::new();
        for m in source {
            let mut m = validate_model(m)?;
            if id == active && m["id"] == active_config["model"] {
                let label = m["name"].clone();
                m = validate_model(&model(&active_config))?;
                m["name"] = label;
            }
            if !model_ids.insert(m["id"].as_str().unwrap().to_owned()) { return Err("Duplicate model ID".into()); }
            models.push(m);
        }
        if id == active && !models.iter().any(|m| m["id"] == active_config["model"]) {
            models.push(validate_model(&model(&active_config))?);
        }
        let base = normalize_url(connection["baseUrl"].as_str().ok_or("Model base URL is required")?)?;
        providers.push(json!({"id":id,"name":name,"enabled":p["enabled"].as_bool().unwrap_or(true),"baseUrl":base,"api":api,"keyStorage":mode,"hasApiKey":false,"models":models}));
    }
    let selected = providers.iter().find(|p| p["id"] == active).ok_or("Select an existing provider before removing it")?;
    settings["provider"]["providerId"] = json!(active);
    settings["provider"]["providerName"] = selected["name"].clone();
    settings["provider"]["enabled"] = selected["enabled"].clone();
    settings["modelProviders"] = json!(providers);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_migration_preserves_model_and_key_slot_and_metadata_is_validated() {
        let mut s = json!({"provider":{"baseUrl":"https://example.test/v1","model":"my-model","hasApiKey":true,"vision":true}});
        migrate(&mut s);
        assert_eq!(s["provider"]["providerId"], "legacy");
        assert_eq!(s["modelProviders"][0]["models"][0]["vision"],true);
        let old = s.clone();
        normalize(&mut s,&old).unwrap();
        assert_eq!(s["modelProviders"][0]["hasApiKey"], false);
        s["modelProviders"][0]["models"][0]["maxTokens"] = json!(99999999);
        assert!(normalize(&mut s,&old).is_err());
    }
    #[test]
    fn credentials_in_urls_and_unsupported_reasoning_are_rejected() {
        assert_eq!(normalize_url("http://127.0.0.1:11434").unwrap(), "http://127.0.0.1:11434/v1");
        assert!(normalize_url("https://secret@example.test").is_err());
        assert!(normalize_url("http://remote.test/v1").is_err());
        assert!(validate_model(&json!({"id":"m","reasoning":"high","reasoningLevels":["low"]})).is_err());
    }
}
