use crate::store::Store;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub const SYSTEM: &str = "system";
pub const LOCAL: &str = "local";

trait SystemKeyStore: Send + Sync {
    fn read(&self, binding: &str) -> Result<Option<String>, String>;
    fn save(&self, binding: &str, key: &str) -> Result<(), String>;
}

struct KeychainStore(String);
impl SystemKeyStore for KeychainStore {
    fn read(&self, binding: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(&self.0, &format!("model-provider-{binding}"))
            .map_err(|_| "System credential storage is unavailable")?;
        match entry.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("Cannot access the saved key. Enter it again in Settings, or restart to retry system authorization.".into()),
        }
    }
    fn save(&self, binding: &str, key: &str) -> Result<(), String> {
        keyring::Entry::new(&self.0, &format!("model-provider-{binding}"))
            .map_err(|_| "System credential storage is unavailable")?
            .set_password(key)
            .map_err(|_| "Cannot save the key in system credential storage".into())
    }
}

#[derive(Default, Serialize, Deserialize)]
struct LocalKeys {
    providers: HashMap<String, String>,
}

/// The Rust host owns secrets. Merely constructing the store never opens the keychain.
pub struct ModelCredentials {
    system: Box<dyn SystemKeyStore>,
    directory: PathBuf,
    cache: Mutex<HashMap<String, Result<Option<String>, String>>>,
}
impl ModelCredentials {
    pub fn new(service: String, data_dir: &Path) -> Self {
        Self {
            system: Box::new(KeychainStore(service)),
            directory: data_dir.join("credentials"),
            cache: Mutex::new(HashMap::new()),
        }
    }

    fn binding(base: &str, scope: Option<&str>) -> Result<String, String> {
        let base = crate::account::account_base(base)?;
        let identity = match scope.filter(|id| *id != "legacy") {
            Some(id) => format!("{base}\nprovider:{id}"),
            None => base,
        };
        Ok(Sha256::digest(identity.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect())
    }

    pub fn validate_mode(mode: &str) -> Result<(), String> {
        if matches!(mode, SYSTEM | LOCAL) {
            Ok(())
        } else {
            Err("Unsupported API key storage".into())
        }
    }

    fn read_local(&self) -> Result<LocalKeys, String> {
        let path = self.directory.join("model-keys.json");
        if let Ok(info) = fs::symlink_metadata(&self.directory) {
            if !info.is_dir() || info.file_type().is_symlink() {
                return Err("Invalid local credential directory".into());
            }
        }
        let info = match fs::symlink_metadata(&path) {
            Ok(info) => info,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(LocalKeys::default())
            }
            Err(_) => return Err("Cannot read the local key file".into()),
        };
        if !info.is_file() || info.file_type().is_symlink() || info.len() > 1024 * 1024 {
            return Err("Invalid local key file".into());
        }
        let bytes = fs::read(path).map_err(|_| "Cannot read the local key file")?;
        serde_json::from_slice(&bytes)
            .map_err(|_| "Local key file is damaged; restore it before saving".into())
    }

    fn save_local(&self, binding: String, key: &str) -> Result<(), String> {
        let mut keys = self.read_local()?;
        keys.providers.insert(binding, key.to_owned());
        fs::create_dir_all(&self.directory)
            .map_err(|_| "Cannot create the local credential directory")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.directory, fs::Permissions::from_mode(0o700))
                .map_err(|_| "Cannot protect the local credential directory")?;
        }
        let temporary = self
            .directory
            .join(format!(".{}.tmp", uuid::Uuid::new_v4()));
        let result: Result<(), String> = (|| {
            let mut options = OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options
                .open(&temporary)
                .map_err(|_| "Cannot create the local key file")?;
            file.write_all(
                &serde_json::to_vec(&keys).map_err(|_| "Cannot encode the local key file")?,
            )
            .map_err(|_| "Cannot write the local key file")?;
            file.sync_all()
                .map_err(|_| "Cannot save the local key file")?;
            drop(file);
            fs::rename(&temporary, self.directory.join("model-keys.json"))
                .map_err(|_| "Cannot replace the local key file")?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }

    /// Metadata checks for system storage never resolve the secret or prompt for access.
    pub fn is_configured(&self, base: &str, mode: &str, saved_hint: bool) -> Result<bool, String> {
        self.configured_scoped(base, mode, saved_hint, None)
    }

    pub fn configured_scoped(&self, base: &str, mode: &str, saved_hint: bool, scope: Option<&str>) -> Result<bool, String> {
        Self::validate_mode(mode)?;
        let binding = Self::binding(base, scope)?;
        if mode == LOCAL {
            return Ok(self.read_local()?.providers.contains_key(&binding));
        }
        let cache = self.cache.lock().unwrap();
        Ok(saved_hint || matches!(cache.get(&format!("{mode}:{binding}")), Some(Ok(Some(_)))))
    }

    /// Cache successful reads, missing items AND denied reads: no repeated dialogs per message.
    pub fn load(&self, base: &str, mode: &str) -> Result<String, String> {
        self.load_scoped(base, mode, None)
    }

    pub fn load_scoped(&self, base: &str, mode: &str, scope: Option<&str>) -> Result<String, String> {
        Self::validate_mode(mode)?;
        let binding = Self::binding(base, scope)?;
        let cache_key = format!("{mode}:{binding}");
        let mut cache = self.cache.lock().unwrap();
        let result = cache.entry(cache_key).or_insert_with(|| {
            if mode == LOCAL {
                Ok(self.read_local()?.providers.remove(&binding))
            } else {
                self.system.read(&binding)
            }
        });
        result
            .clone()?
            .ok_or_else(|| "Configure your API key in settings first".into())
    }

    pub fn save(&self, base: &str, mode: &str, key: &str) -> Result<(), String> {
        self.save_scoped(base, mode, key, None)
    }

    pub fn save_scoped(&self, base: &str, mode: &str, key: &str, scope: Option<&str>) -> Result<(), String> {
        Self::validate_mode(mode)?;
        let binding = Self::binding(base, scope)?;
        let mut cache = self.cache.lock().unwrap();
        if mode == LOCAL {
            self.save_local(binding.clone(), key)?;
        } else {
            self.system.save(&binding, key)?;
        }
        cache.insert(format!("{mode}:{binding}"), Ok(Some(key.to_owned())));
        Ok(())
    }

    pub fn load_provider(&self, provider: &serde_json::Value) -> Result<String, String> {
        self.load_scoped(provider["baseUrl"].as_str().ok_or("Missing model URL")?,
            provider["keyStorage"].as_str().unwrap_or(SYSTEM), provider["providerId"].as_str())
    }

    /// Import non-secret settings only. Copying credentials requires an explicit user action.
    pub fn import_legacy_settings(
        store: &Store,
        legacy_database: Option<&Path>,
    ) -> Result<(), String> {
        if store.get("settings")?.is_some() {
            return Ok(());
        }
        let Some(path) = legacy_database.filter(|path| path.is_file()) else {
            return Ok(());
        };
        let database = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "Cannot read previous model settings")?;
        let settings: Option<String> = database
            .query_row(
                "SELECT value FROM settings WHERE key='settings'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "Cannot read previous model settings")?;
        if let Some(text) = settings {
            let mut settings: serde_json::Value =
                serde_json::from_str(&text).map_err(|_| "Invalid previous model settings")?;
            settings["provider"]["hasApiKey"] = serde_json::json!(false);
            store.set("settings", &settings.to_string())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    struct FixtureStore {
        reads: Arc<AtomicUsize>,
        deny: bool,
    }
    impl SystemKeyStore for FixtureStore {
        fn read(&self, _: &str) -> Result<Option<String>, String> {
            self.reads.fetch_add(1, Ordering::Relaxed);
            if self.deny {
                Err("access denied".into())
            } else {
                Ok(Some("fixture-system-key".into()))
            }
        }
        fn save(&self, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
    }

    #[test]
    fn system_metadata_and_saved_keys_do_not_read_keychain_and_denials_are_not_retried() {
        let reads = Arc::new(AtomicUsize::new(0));
        let credentials = ModelCredentials {
            system: Box::new(FixtureStore {
                reads: reads.clone(),
                deny: true,
            }),
            directory: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
            cache: Mutex::new(HashMap::new()),
        };
        let base = "https://example.test/v1";
        assert!(credentials.is_configured(base, SYSTEM, true).unwrap());
        assert_eq!(reads.load(Ordering::Relaxed), 0);
        assert!(credentials.load(base, SYSTEM).is_err());
        assert!(credentials.load(base, SYSTEM).is_err());
        assert_eq!(reads.load(Ordering::Relaxed), 1);
        credentials
            .save(base, SYSTEM, "replacement-fixture-key")
            .unwrap();
        assert_eq!(
            credentials.load(base, SYSTEM).unwrap(),
            "replacement-fixture-key"
        );
        assert_eq!(reads.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn local_keys_survive_restart_are_endpoint_bound_and_never_access_system_storage() {
        let reads = Arc::new(AtomicUsize::new(0));
        let directory =
            std::env::temp_dir().join(format!("dlow-credentials-{}", uuid::Uuid::new_v4()));
        let credentials = ModelCredentials {
            system: Box::new(FixtureStore {
                reads: reads.clone(),
                deny: true,
            }),
            directory: directory.clone(),
            cache: Mutex::new(HashMap::new()),
        };
        let base = "https://example.test/v1";
        credentials.save(base, LOCAL, "local-fixture-key").unwrap();
        credentials
            .save("https://second.test/v1", LOCAL, "other-fixture-key")
            .unwrap();
        let restarted = ModelCredentials {
            system: Box::new(FixtureStore {
                reads: reads.clone(),
                deny: true,
            }),
            directory: directory.clone(),
            cache: Mutex::new(HashMap::new()),
        };
        assert_eq!(restarted.load(base, LOCAL).unwrap(), "local-fixture-key");
        restarted.save_scoped(base, LOCAL, "profile-one-key", Some("one")).unwrap();
        restarted.save_scoped(base, LOCAL, "profile-two-key", Some("two")).unwrap();
        assert_eq!(restarted.load_scoped(base, LOCAL, Some("one")).unwrap(), "profile-one-key");
        assert_eq!(restarted.load_scoped(base, LOCAL, Some("two")).unwrap(), "profile-two-key");
        assert_eq!(restarted.load_scoped(base, LOCAL, Some("legacy")).unwrap(), "local-fixture-key");
        assert!(!restarted
            .is_configured("https://unknown.test/v1", LOCAL, true)
            .unwrap());
        assert!(restarted.load("https://unknown.test/v1", LOCAL).is_err());
        assert_eq!(reads.load(Ordering::Relaxed), 0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(directory.join("model-keys.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(directory).unwrap();
    }
}
