use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    pub id: String,
    pub title: String,
    pub due_at: i64,
    pub status: String,
    pub revision: i64,
    pub created_at: i64,
}

pub struct Store {
    pub conn: Connection,
}

impl Store {
    /// The same validated tool gateway is exercised by the native host and the live integration driver.
    pub fn execute_tool(&self, request: &Value, now: i64) -> Result<Value, String> {
        match request["name"].as_str() {
            Some("list_reminders") => Ok(json!(self.reminders()?)),
            Some("create_reminder") => {
                let args = &request["args"];
                let title = args["title"].as_str().ok_or("Reminder title is required")?;
                let due_at = match (args.get("delay_seconds"), args.get("due_at")) {
                    (Some(seconds), None) => {
                        let seconds = seconds
                            .as_i64()
                            .filter(|n| (1..=316_224_000).contains(n))
                            .ok_or("Invalid reminder duration")?;
                        now.checked_add(seconds.checked_mul(1000).ok_or("Invalid duration")?)
                            .ok_or("Invalid duration")?
                    }
                    (None, Some(time)) => chrono::DateTime::parse_from_rfc3339(
                        time.as_str().ok_or("Invalid reminder datetime")?,
                    )
                    .map_err(|_| "Use an ISO 8601 datetime with a timezone")?
                    .timestamp_millis(),
                    _ => return Err("Provide exactly one of delay_seconds and due_at".into()),
                };
                let operation_id = request["operationId"]
                    .as_str()
                    .ok_or("Missing operation ID")?;
                Ok(json!(self.create_reminder(
                    title,
                    due_at,
                    operation_id,
                    now
                )?))
            }
            _ => Err("This tool is not available in this product".into()),
        }
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        let store = Self { conn };
        store
            .conn
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS reminders (
                id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL, due_at INTEGER NOT NULL,
                status TEXT NOT NULL, revision INTEGER NOT NULL,
                created_at INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status, due_at);
             CREATE TABLE IF NOT EXISTS reminder_occurrences (
                reminder_id TEXT NOT NULL, revision INTEGER NOT NULL, delivered_at INTEGER NOT NULL,
                PRIMARY KEY(reminder_id, revision)
             );
             CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT NOT NULL,
                kind TEXT NOT NULL, extension TEXT NOT NULL, path TEXT NOT NULL,
                size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL,
                operation_id TEXT UNIQUE, extracted_text TEXT
             );
             CREATE INDEX IF NOT EXISTS assets_session ON assets(session_id,created_at);
             PRAGMA user_version=2;",
            )
            .map_err(|e| e.to_string())?;
        Ok(store)
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reminders(&self) -> Result<Vec<Reminder>, String> {
        let mut statement = self.conn.prepare("SELECT id,title,due_at,status,revision,created_at FROM reminders ORDER BY CASE status WHEN 'due' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,due_at LIMIT 300")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |r| {
                Ok(Reminder {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    due_at: r.get(2)?,
                    status: r.get(3)?,
                    revision: r.get(4)?,
                    created_at: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn create_reminder(
        &self,
        title: &str,
        due_at: i64,
        operation_id: &str,
        now: i64,
    ) -> Result<Reminder, String> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 200 {
            return Err("Reminder title must contain 1–200 characters".into());
        }
        if operation_id.is_empty() || operation_id.len() > 200 {
            return Err("Invalid operation ID".into());
        }
        // A retry returns its committed record even if its original due time has passed.
        let existing = self.conn.query_row("SELECT id,title,due_at,status,revision,created_at FROM reminders WHERE operation_id=?1", [operation_id], |r| Ok(Reminder {
            id:r.get(0)?,title:r.get(1)?,due_at:r.get(2)?,status:r.get(3)?,revision:r.get(4)?,created_at:r.get(5)?,
        })).optional().map_err(|e|e.to_string())?;
        if let Some(reminder) = existing {
            return Ok(reminder);
        }
        if due_at <= now || due_at > now.saturating_add(10 * 366 * 86_400_000) {
            return Err("Reminder time must be in the future and within ten years".into());
        }
        let reminder = Reminder {
            id: Uuid::new_v4().to_string(),
            title: title.into(),
            due_at,
            status: "pending".into(),
            revision: 1,
            created_at: now,
        };
        self.conn.execute("INSERT INTO reminders(id,operation_id,title,due_at,status,revision,created_at) VALUES(?1,?2,?3,?4,'pending',1,?5)", params![reminder.id,operation_id,title,due_at,now])
            .map_err(|e|e.to_string())?;
        Ok(reminder)
    }

    pub fn update_reminder(
        &self,
        id: &str,
        revision: i64,
        action: &str,
        now: i64,
    ) -> Result<(), String> {
        let changed = match action {
            "complete" => self.conn.execute("UPDATE reminders SET status='completed',revision=revision+1 WHERE id=?1 AND revision=?2 AND status IN ('pending','due')", params![id,revision]),
            "cancel" => self.conn.execute("UPDATE reminders SET status='cancelled',revision=revision+1 WHERE id=?1 AND revision=?2 AND status IN ('pending','due')", params![id,revision]),
            "snooze" => self.conn.execute("UPDATE reminders SET status='pending',due_at=?3,revision=revision+1 WHERE id=?1 AND revision=?2 AND status IN ('pending','due')", params![id,revision,now+600_000]),
            _ => return Err("Unknown reminder action".into()),
        }.map_err(|e|e.to_string())?;
        if changed == 0 {
            return Err("Reminder changed or no longer exists; refresh and try again".into());
        }
        Ok(())
    }

    pub fn next_due(&self) -> Option<i64> {
        self.conn
            .query_row(
                "SELECT MIN(due_at) FROM reminders WHERE status='pending'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(None)
    }

    pub fn claim_due(&mut self, now: i64) -> Result<Vec<Reminder>, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut due = Vec::new();
        {
            let mut statement = tx.prepare("SELECT id,title,due_at,status,revision,created_at FROM reminders WHERE status='pending' AND due_at<=?1 ORDER BY due_at LIMIT 100")
                .map_err(|e|e.to_string())?;
            let rows = statement
                .query_map([now], |r| {
                    Ok(Reminder {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        due_at: r.get(2)?,
                        status: "due".into(),
                        revision: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                due.push(row.map_err(|e| e.to_string())?);
            }
        }
        for reminder in &due {
            tx.execute("INSERT OR IGNORE INTO reminder_occurrences(reminder_id,revision,delivered_at) VALUES(?1,?2,?3)",params![reminder.id,reminder.revision,now]).map_err(|e|e.to_string())?;
            tx.execute(
                "UPDATE reminders SET status='due' WHERE id=?1 AND revision=?2",
                params![reminder.id, reminder.revision],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(due)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tool_gateway_bounds_durations_and_requires_one_unambiguous_time() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        for args in [
            json!({"title":"break","delay_seconds":-1}),
            json!({"title":"break","delay_seconds":18446744073709551615u64}),
            json!({"title":"break","delay_seconds":60,"due_at":"2026-12-01T09:00:00+08:00"}),
            json!({"title":"break","due_at":"2026-12-01T09:00:00"}),
        ] {
            assert!(store
                .execute_tool(
                    &json!({"name":"create_reminder","args":args,"operationId":"invalid"}),
                    1_000
                )
                .is_err());
        }
        assert!(store
            .execute_tool(
                &json!({"name":"shell","args":{},"operationId":"invalid"}),
                1_000
            )
            .is_err());
        assert!(store.reminders().unwrap().is_empty());
        let valid=store.execute_tool(&json!({"name":"create_reminder","args":{"title":"break","delay_seconds":60},"operationId":"valid"}),1_000).unwrap();
        assert_eq!(valid["dueAt"], 61_000);
    }
    #[test]
    fn committed_reminder_survives_retry_and_fires_once_per_revision() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let first = store
            .create_reminder("Take a break", 2_000, "operation-1", 1_000)
            .unwrap();
        let retried = store
            .create_reminder("Take a break", 2_000, "operation-1", 3_000)
            .unwrap();
        assert_eq!(first.id, retried.id);
        assert_eq!(store.claim_due(1_999).unwrap().len(), 0);
        assert_eq!(store.claim_due(2_000).unwrap().len(), 1);
        assert_eq!(store.claim_due(2_001).unwrap().len(), 0);
        store
            .update_reminder(&first.id, 1, "snooze", 2_001)
            .unwrap();
        assert!(store
            .update_reminder(&first.id, 1, "complete", 2_002)
            .is_err());
        assert_eq!(store.claim_due(602_001).unwrap()[0].revision, 2);
        store
            .update_reminder(&first.id, 2, "complete", 602_002)
            .unwrap();
        assert_eq!(store.reminders().unwrap()[0].status, "completed");
    }
    #[test]
    fn invalid_reminders_are_rejected_without_persisting() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        for (title, time) in [("", 2_000), ("break", 999), ("break", i64::MAX)] {
            assert!(store
                .create_reminder(title, time, "invalid", 1_000)
                .is_err());
        }
        assert!(store.reminders().unwrap().is_empty());
    }
    #[test]
    fn restart_preserves_due_state_and_prevents_redelivery() {
        let path =
            std::env::temp_dir().join(format!("dlow-reminder-test-{}.sqlite", Uuid::new_v4()));
        {
            let mut store = Store::open(&path).unwrap();
            store
                .create_reminder("Restart test", 2_000, "restart", 1_000)
                .unwrap();
            assert_eq!(store.claim_due(3_000).unwrap().len(), 1);
        }
        {
            let mut store = Store::open(&path).unwrap();
            assert_eq!(store.reminders().unwrap()[0].status, "due");
            assert!(store.claim_due(4_000).unwrap().is_empty());
        }
        let _ = std::fs::remove_file(path);
    }
}
