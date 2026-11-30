use serde_json::{json, Value};

/// Read-only compatibility projection. The runtime owns and persists all new statistics.
/// Older transcripts can expose an existing provider report without starting a model/runtime.
pub fn project(document: &Value, provider: &Value) -> Value {
    if document["contextUsage"].is_object() {
        return document["contextUsage"].clone();
    }
    let Some(messages) = document["agentMessages"].as_array() else {
        return Value::Null;
    };
    let compacted_at = document["contextCheckpoint"]["createdAt"]
        .as_u64()
        .unwrap_or(0);
    for message in messages.iter().rev() {
        if message["role"] != "assistant"
            || matches!(message["stopReason"].as_str(), Some("error" | "aborted"))
        {
            continue;
        }
        let timestamp = message["timestamp"].as_u64().unwrap_or(0);
        if compacted_at > 0 && timestamp <= compacted_at {
            return Value::Null;
        }
        let usage = &message["usage"];
        let Some(input) = usage["input"].as_u64() else {
            continue;
        };
        let Some(output) = usage["output"].as_u64() else {
            continue;
        };
        let cache_read = usage["cacheRead"].as_u64().unwrap_or(0);
        let cache_write = usage["cacheWrite"].as_u64().unwrap_or(0);
        let Some(input) = input
            .checked_add(cache_read)
            .and_then(|n| n.checked_add(cache_write))
        else {
            continue;
        };
        let Some(total) = input.checked_add(output) else {
            continue;
        };
        if input == 0 {
            continue;
        }
        let api = message["api"].as_str().unwrap_or("openai-completions");
        if !matches!(api, "openai-completions" | "openai-responses") {
            continue;
        }
        return json!({
            "modelId": message["model"], "api": api,
            "contextWindow": provider["contextWindow"].as_u64().unwrap_or(131072),
            "maxOutputTokens": provider["maxTokens"].as_u64().unwrap_or(8192),
            "usedTokens": total, "source": "provider", "revision": 0, "updatedAt": timestamp,
            "canCompact": messages.iter().filter(|m| m["role"] != "system").count() > 1,
            "lastResponse": {
                "inputTokens": input, "outputTokens": output,
                "cacheReadTokens": if cache_read > 0 { json!(cache_read) } else { Value::Null },
                "reasoningTokens": usage["reasoning"].as_u64().filter(|n| *n > 0)
            }
        });
    }
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_saved_provider_usage_without_inventing_missing_breakdowns() {
        let document = json!({"agentMessages":[{"role":"user","content":"private content"},
            {"role":"assistant","model":"example","api":"openai-completions","timestamp":200,
             "stopReason":"stop","usage":{"input":8000,"output":1000,"cacheRead":4000,"cacheWrite":0}}]});
        let value = project(&document, &json!({"contextWindow":100000,"maxTokens":8000}));
        assert_eq!(value["usedTokens"], 13000);
        assert_eq!(value["lastResponse"]["inputTokens"], 12000);
        assert_eq!(value["lastResponse"]["cacheReadTokens"], 4000);
        assert!(value["lastResponse"]["reasoningTokens"].is_null());
        assert!(value["requestEstimate"].is_null());
        assert!(!value.to_string().contains("private content"));
    }

    #[test]
    fn absent_usage_and_pre_compaction_usage_remain_unknown() {
        assert!(project(&json!({}), &json!({})).is_null());
        let mut document = json!({"contextCheckpoint":{"createdAt":300},"agentMessages":[
            {"role":"assistant","model":"example","timestamp":200,"stopReason":"stop",
            "usage":{"input":5000,"output":1000,"cacheRead":0}}]});
        assert!(project(&document, &json!({})).is_null());
        document["contextCheckpoint"] = Value::Null;
        assert!(project(&document, &json!({}))["lastResponse"]["cacheReadTokens"].is_null());
        document["contextUsage"] = json!({"usedTokens":100,"source":"estimated"});
        assert_eq!(project(&document, &json!({})), document["contextUsage"]);
    }
}
