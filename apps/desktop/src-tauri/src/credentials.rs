use crate::store::Store;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;

const LEGACY_SERVICE: &str = "com.dlow.pet-agent";
const DEFAULT_BASE: &str = "https://www.dlowapi.me/v1";

/// Credentials are bound to the normalized model endpoint and the application variant.
pub struct ModelCredentials {
    service: String,
}
impl ModelCredentials {
    pub fn new(service: String) -> Self {
        Self { service }
    }
    pub fn entry(&self, base: &str) -> Result<keyring::Entry, String> {
        let base = crate::account::account_base(base)?;
        let digest = Sha256::digest(base.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        keyring::Entry::new(&self.service, &format!("model-provider-{digest}"))
            .map_err(|_| "System credential storage is unavailable".into())
    }
    pub fn migrate(&self, store: &Store, legacy_database: Option<&Path>) -> Result<(), String> {
        if store.get("model_credential_binding")?.as_deref() == Some("2") {
            return Ok(());
        }
        let legacy = legacy_database
            .filter(|path| path.is_file())
            .and_then(|path| {
                Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()
            });
        let read_legacy = |name: &str| -> Option<String> {
            legacy
                .as_ref()?
                .query_row("SELECT value FROM settings WHERE key=?1", [name], |row| {
                    row.get(0)
                })
                .optional()
                .ok()
                .flatten()
        };
        if self.service != LEGACY_SERVICE && store.get("settings")?.is_none() {
            if let Some(settings) = read_legacy("settings") {
                store.set("settings", &settings)?;
            }
        }
        let settings = store
            .get("settings")?
            .and_then(|value| serde_json::from_str::<Value>(&value).ok());
        let base = settings
            .as_ref()
            .and_then(|value| value["provider"]["baseUrl"].as_str())
            .unwrap_or(DEFAULT_BASE)
            .to_owned();
        let destination = self.entry(&base)?;
        if destination.get_password().is_err()
            && (self.service == LEGACY_SERVICE || legacy.is_some())
        {
            let source = ModelCredentials::new(LEGACY_SERVICE.into());
            let bound = source
                .entry(&base)
                .ok()
                .and_then(|entry| entry.get_password().ok());
            let legacy_settings = if self.service == LEGACY_SERVICE {
                settings
            } else {
                read_legacy("settings").and_then(|value| serde_json::from_str::<Value>(&value).ok())
            };
            let legacy_base = legacy_settings
                .as_ref()
                .and_then(|value| value["provider"]["baseUrl"].as_str())
                .unwrap_or(DEFAULT_BASE);
            let binding = if self.service == LEGACY_SERVICE {
                None
            } else {
                read_legacy("model_credential_binding")
            };
            let raw = if binding.as_deref() != Some("2")
                && crate::account::account_base(legacy_base).ok()
                    == crate::account::account_base(&base).ok()
            {
                keyring::Entry::new(LEGACY_SERVICE, "model-provider")
                    .ok()
                    .and_then(|entry| entry.get_password().ok())
            } else {
                None
            };
            if let Some(key) = bound.or(raw) {
                destination
                    .set_password(&key)
                    .map_err(|_| "Cannot migrate the saved model key securely")?;
            }
        }
        store.set("model_credential_binding", "2")?;
        Ok(())
    }
}
