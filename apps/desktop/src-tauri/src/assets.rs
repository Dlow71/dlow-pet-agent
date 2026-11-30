use crate::{now_ms, store::Store};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub const MAX_ASSET_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub session_id: String,
    pub name: String,
    pub kind: String,
    pub extension: String,
    pub size: usize,
    pub created_at: i64,
    pub extracted_text: Option<String>,
}

impl Asset {
    pub fn image_mime_type(&self) -> Option<&'static str> {
        match self.extension.as_str() {
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "webp" => Some("image/webp"),
            _ => None,
        }
    }
}

/// Immutable imported snapshots and output copies. Original user files are never overwritten.
pub struct FileVault {
    pub root: PathBuf,
}

impl FileVault {
    pub fn get(&self, store: &Store, id: &str) -> Result<Asset, String> {
        store.conn.query_row("SELECT id,session_id,name,kind,extension,size,created_at,extracted_text FROM assets WHERE id=?1",[id],|row|Ok(Asset{id:row.get(0)?,session_id:row.get(1)?,name:row.get(2)?,kind:row.get(3)?,extension:row.get(4)?,size:row.get(5)?,created_at:row.get(6)?,extracted_text:row.get(7)?})).map_err(|_|"File is not registered in this application".into())
    }
    pub fn list(&self, store: &Store) -> Result<Vec<Asset>, String> {
        let mut query=store.conn.prepare("SELECT id,session_id,name,kind,extension,size,created_at,extracted_text FROM assets ORDER BY created_at DESC LIMIT 200").map_err(|e|e.to_string())?;
        let rows = query
            .query_map([], |row| {
                Ok(Asset {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    name: row.get(2)?,
                    kind: row.get(3)?,
                    extension: row.get(4)?,
                    size: row.get(5)?,
                    created_at: row.get(6)?,
                    extracted_text: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn import(&self, store: &Store, source: &Path, session_id: &str) -> Result<Asset, String> {
        let file = File::open(source).map_err(|_| "Cannot read the selected file")?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("Select a regular file".into());
        }
        let mut bytes = Vec::new();
        file.take(MAX_ASSET_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid file name")?;
        self.create(store, session_id, name, "attachment", &bytes, None, None)
    }

    pub fn create(
        &self,
        store: &Store,
        session_id: &str,
        name: &str,
        kind: &str,
        bytes: &[u8],
        operation_id: Option<&str>,
        extracted_text: Option<&str>,
    ) -> Result<Asset, String> {
        if let Some(operation_id) = operation_id {
            let existing: Option<String> = store
                .conn
                .query_row(
                    "SELECT id FROM assets WHERE operation_id=?1",
                    [operation_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                let asset = self.get(store, &id)?;
                if asset.session_id != session_id {
                    return Err("Operation belongs to another conversation".into());
                }
                return Ok(asset);
            }
        }
        if bytes.is_empty() || bytes.len() > MAX_ASSET_BYTES {
            return Err("Files must contain 1 byte to 8 MiB".into());
        }
        if name.is_empty()
            || name.chars().count() > 160
            || name.contains(['/', '\\', ':', '\0'])
            || name == "."
            || name == ".."
        {
            return Err("Use a plain file name without a path".into());
        }
        let extension = Path::new(name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !matches!(
            extension.as_str(),
            "txt"
                | "md"
                | "csv"
                | "json"
                | "docx"
                | "xlsx"
                | "pptx"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
        ) {
            return Err(
                "Supported files: TXT, MD, CSV, JSON, DOCX, XLSX, PPTX, PNG, JPEG and WebP".into(),
            );
        }
        if matches!(extension.as_str(), "docx" | "xlsx" | "pptx")
            && !bytes.starts_with(b"PK\x03\x04")
        {
            return Err("This is not a valid Office Open XML file".into());
        }
        if extension == "png" && !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("Invalid PNG image".into());
        }
        if matches!(extension.as_str(), "jpg" | "jpeg") && !bytes.starts_with(&[255, 216, 255]) {
            return Err("Invalid JPEG image".into());
        }
        if extension == "webp" && !(bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        {
            return Err("Invalid WebP image".into());
        }
        let id = Uuid::new_v4().to_string();
        let directory = self.root.join(&id);
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        let path = directory.join(name);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|e| e.to_string())?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        let sha256 = Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let created_at = now_ms();
        store.conn.execute("INSERT INTO assets(id,session_id,name,kind,extension,path,size,sha256,created_at,operation_id,extracted_text) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![id,session_id,name,kind,extension,path.to_string_lossy(),bytes.len(),sha256,created_at,operation_id,extracted_text]).map_err(|e|e.to_string())?;
        Ok(Asset {
            id,
            session_id: session_id.into(),
            name: name.into(),
            kind: kind.into(),
            extension,
            size: bytes.len(),
            created_at,
            extracted_text: extracted_text.map(str::to_string),
        })
    }

    pub fn read(
        &self,
        store: &Store,
        id: &str,
        session_id: &str,
    ) -> Result<(Asset, Vec<u8>), String> {
        let record: Option<(String, String)> = store
            .conn
            .query_row(
                "SELECT path,sha256 FROM assets WHERE id=?1 AND session_id=?2",
                params![id, session_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let (path, expected) =
            record.ok_or("This file is not available in the current conversation")?;
        let canonical = Path::new(&path)
            .canonicalize()
            .map_err(|_| "File is missing")?;
        if !canonical.starts_with(self.root.canonicalize().map_err(|e| e.to_string())?) {
            return Err("File escaped the application vault".into());
        }
        let file = File::open(canonical).map_err(|_| "Cannot read the file")?;
        let mut bytes = Vec::new();
        file.take(MAX_ASSET_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > MAX_ASSET_BYTES
            || Sha256::digest(&bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
                != expected
        {
            return Err("File changed after it was imported; select it again".into());
        }
        let asset = self.get(store, id)?;
        Ok((asset, bytes))
    }

    pub fn read_json(
        &self,
        store: &Store,
        id: &str,
        session_id: &str,
    ) -> Result<serde_json::Value, String> {
        let (asset, bytes) = self.read(store, id, session_id)?;
        Ok(serde_json::json!({"asset":asset,"dataBase64":STANDARD.encode(bytes)}))
    }

    pub fn path(&self, store: &Store, id: &str) -> Result<PathBuf, String> {
        let path: String = store
            .conn
            .query_row("SELECT path FROM assets WHERE id=?1", [id], |r| r.get(0))
            .map_err(|_| "Unknown output file")?;
        let canonical = Path::new(&path)
            .canonicalize()
            .map_err(|_| "Output file is missing")?;
        if !canonical.starts_with(self.root.canonicalize().map_err(|e| e.to_string())?) {
            return Err("File escaped the application vault".into());
        }
        Ok(canonical)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_snapshots_validate_formats_and_stay_conversation_scoped() {
        let root = std::env::temp_dir().join(format!("dlow-image-vault-{}", Uuid::new_v4()));
        let vault = FileVault { root: root.clone() };
        let store = Store::open(Path::new(":memory:")).unwrap();
        for (name, bytes, mime) in [
            (
                "clipboard.png",
                b"\x89PNG\r\n\x1a\nimage".as_slice(),
                "image/png",
            ),
            ("photo.jpg", b"\xff\xd8\xffimage".as_slice(), "image/jpeg"),
            (
                "image.webp",
                b"RIFF\x00\x00\x00\x00WEBPimage".as_slice(),
                "image/webp",
            ),
        ] {
            let asset = vault
                .create(&store, "session-a", name, "attachment", bytes, None, None)
                .unwrap();
            assert_eq!(asset.image_mime_type(), Some(mime));
            assert_eq!(vault.read(&store, &asset.id, "session-a").unwrap().1, bytes);
            assert!(vault.read(&store, &asset.id, "session-b").is_err());
            assert!(vault
                .create(
                    &store,
                    "session-a",
                    name,
                    "attachment",
                    b"not an image",
                    None,
                    None
                )
                .is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn imported_files_are_immutable_scoped_snapshots_and_output_retries_are_idempotent() {
        let root = std::env::temp_dir().join(format!("dlow-vault-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("source.txt");
        fs::write(&source, "original").unwrap();
        let vault = FileVault {
            root: root.join("vault"),
        };
        let store = Store::open(Path::new(":memory:")).unwrap();
        let asset = vault.import(&store, &source, "session-a").unwrap();
        fs::write(&source, "later changes").unwrap();
        assert_eq!(
            vault.read(&store, &asset.id, "session-a").unwrap().1,
            b"original"
        );
        assert!(vault.read(&store, &asset.id, "session-b").is_err());
        let first = vault
            .create(
                &store,
                "session-a",
                "result.txt",
                "artifact",
                b"saved",
                Some("operation-a"),
                None,
            )
            .unwrap();
        let retry = vault
            .create(
                &store,
                "session-a",
                "result.txt",
                "artifact",
                b"saved",
                Some("operation-a"),
                None,
            )
            .unwrap();
        assert_eq!(first.id, retry.id);
        assert_eq!(vault.list(&store).unwrap().len(), 2);
        assert!(vault
            .create(
                &store,
                "session-a",
                "../escaped.txt",
                "artifact",
                b"no",
                None,
                None
            )
            .is_err());
        fs::write(vault.path(&store, &first.id).unwrap(), "tampered").unwrap();
        assert!(vault.read(&store, &first.id, "session-a").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
