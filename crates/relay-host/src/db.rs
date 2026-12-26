//! Durable state. Everything acknowledged to a client is committed here first.
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String, pub name: String, pub color: String, pub role: String, pub status: String,
    pub caps: Vec<String>, pub verify: String, pub created: i64,
}
impl Device {
    pub fn is_host(&self) -> bool { self.role == "host" }
    pub fn active(&self) -> bool { self.status == "active" }
    /// Submitting input to Claude is tied to the host's own sign-in and is never grantable.
    pub fn can(&self, cap: &str) -> bool {
        self.active() && (self.is_host() || (cap != "agent.submit" && cap != "admin" && self.caps.iter().any(|c| c == cap)))
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String, pub name: String, pub size: u64, pub sha256: String, pub source: String,
    pub creator: String, pub created: i64, #[serde(skip)] pub session: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String, pub session_id: Option<String>, pub cwd: String, pub title: String,
    pub state: String, pub origin: String, pub created: i64,
}

pub const SCHEMA: i64 = 2;

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub struct Db { pub c: Connection }
type R<T> = rusqlite::Result<T>;

impl Db {
    pub fn open(p: &Path) -> R<Self> {
        let c = Connection::open(p)?;
        c.pragma_update(None, "journal_mode", "WAL")?;
        c.pragma_update(None, "synchronous", "FULL")?;
        // Keep a copy of version 1 records before adding to them, and never open newer ones.
        let had: i64 = c.query_row("SELECT v FROM meta WHERE k='schema'", [], |r| r.get::<_, String>(0)).ok().and_then(|v| v.parse().ok()).unwrap_or(SCHEMA);
        if had > SCHEMA { return Err(rusqlite::Error::InvalidParameterName("these records were made by a newer version of Claude Relay. Install that version to open them".into())); }
        let copy = p.with_file_name(format!("relay.schema-{had}.db"));
        if had < SCHEMA && !copy.exists() { c.execute("VACUUM INTO ?1", [copy.to_string_lossy()])?; }
        c.execute_batch("
            CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, name TEXT, color TEXT, role TEXT, status TEXT, caps TEXT, verify TEXT, token_hash TEXT UNIQUE, created INTEGER);
            CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires INTEGER, used INTEGER DEFAULT 0);
            CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT, kind TEXT, data TEXT, ts INTEGER);
            CREATE INDEX IF NOT EXISTS events_run ON events(run, seq);
            CREATE TABLE IF NOT EXISTS receipts(device TEXT, cmd TEXT, state TEXT, result TEXT, ts INTEGER, PRIMARY KEY(device, cmd));
            CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, session_id TEXT, cwd TEXT, title TEXT, state TEXT, origin TEXT, created INTEGER);
            CREATE TABLE IF NOT EXISTS roots(id TEXT PRIMARY KEY, name TEXT, path TEXT UNIQUE);
            CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY, name TEXT, size INTEGER, sha TEXT, source TEXT, creator TEXT, created INTEGER, session TEXT);
            CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, state BLOB, contributors TEXT);
            CREATE TABLE IF NOT EXISTS excluded(session TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, ts INTEGER, device TEXT, action TEXT, target TEXT, result TEXT);
            CREATE TABLE IF NOT EXISTS filedocs(doc TEXT PRIMARY KEY, root TEXT, path TEXT, base TEXT, crlf INTEGER);
            CREATE TABLE IF NOT EXISTS build_cfg(id TEXT PRIMARY KEY, root TEXT, name TEXT, command TEXT, outputs TEXT);
            CREATE TABLE IF NOT EXISTS builds(id TEXT PRIMARY KEY, cfg TEXT, name TEXT, state TEXT, started INTEGER, ended INTEGER, by TEXT, rev TEXT, outputs TEXT, note TEXT);
            CREATE TABLE IF NOT EXISTS organize(id TEXT PRIMARY KEY, pinned INTEGER NOT NULL, archived INTEGER NOT NULL, title TEXT);
            CREATE TABLE IF NOT EXISTS indexed(session TEXT PRIMARY KEY, mtime INTEGER);
            CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(session UNINDEXED, uuid UNINDEXED, role UNINDEXED, body);
            CREATE TABLE IF NOT EXISTS joined(base TEXT PRIMARY KEY, name TEXT, secret BLOB);
            INSERT OR REPLACE INTO meta VALUES('schema','2');
            INSERT OR IGNORE INTO meta VALUES('host_id', lower(hex(randomblob(16))));
        ")?;
        // Nothing survives a host restart, so do not present old runs as live.
        c.execute("UPDATE runs SET state='interrupted' WHERE state IN ('starting','running','idle','waiting')", [])?;
        c.execute("UPDATE builds SET state='interrupted',ended=started WHERE state='running'", [])?;
        c.execute("UPDATE receipts SET state='unknown' WHERE state='dispatched'", [])?;
        Ok(Self { c })
    }
    pub fn meta(&self, k: &str) -> Option<String> {
        self.c.query_row("SELECT v FROM meta WHERE k=?1", [k], |r| r.get(0)).optional().ok().flatten()
    }
    fn dev(r: &rusqlite::Row) -> R<Device> {
        let caps: String = r.get(5)?;
        Ok(Device { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, role: r.get(3)?, status: r.get(4)?,
            caps: serde_json::from_str(&caps).unwrap_or_default(), verify: r.get(6)?, created: r.get(7)? })
    }
    const DEV: &'static str = "SELECT id,name,color,role,status,caps,verify,created FROM devices";
    pub fn device_by_token(&self, hash: &str) -> Option<Device> {
        self.c.query_row(&format!("{} WHERE token_hash=?1", Self::DEV), [hash], Self::dev).optional().ok().flatten()
    }
    pub fn device(&self, id: &str) -> Option<Device> {
        self.c.query_row(&format!("{} WHERE id=?1", Self::DEV), [id], Self::dev).optional().ok().flatten()
    }
    pub fn devices(&self) -> R<Vec<Device>> {
        self.c.prepare(&format!("{} ORDER BY created", Self::DEV))?.query_map([], Self::dev)?.collect()
    }
    pub fn add_device(&self, d: &Device, token_hash: &str) -> R<()> {
        self.c.execute("INSERT INTO devices VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![d.id, d.name, d.color, d.role, d.status, serde_json::to_string(&d.caps).unwrap(), d.verify, token_hash, d.created])?;
        Ok(())
    }
    pub fn set_device(&self, id: &str, status: &str, caps: &[String]) -> R<usize> {
        self.c.execute("UPDATE devices SET status=?2, caps=?3 WHERE id=?1 AND role<>'host'",
            params![id, status, serde_json::to_string(caps).unwrap()])
    }
    pub fn event(&self, run: Option<&str>, kind: &str, data: &Value) -> R<(i64, i64)> {
        let ts = now();
        self.c.execute("INSERT INTO events(run,kind,data,ts) VALUES(?1,?2,?3,?4)", params![run, kind, data.to_string(), ts])?;
        Ok((self.c.last_insert_rowid(), ts))
    }
    pub fn events_since(&self, since: i64, limit: i64) -> R<Vec<(i64, Option<String>, String, Value, i64)>> {
        self.c.prepare("SELECT seq,run,kind,data,ts FROM events WHERE seq>?1 ORDER BY seq LIMIT ?2")?
            .query_map([since, limit], |r| {
                let d: String = r.get(3)?;
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, serde_json::from_str(&d).unwrap_or(Value::Null), r.get(4)?))
            })?.collect()
    }
    pub fn runs(&self) -> R<Vec<Run>> {
        self.c.prepare("SELECT id,session_id,cwd,title,state,origin,created FROM runs ORDER BY created DESC")?
            .query_map([], |r| Ok(Run { id: r.get(0)?, session_id: r.get(1)?, cwd: r.get(2)?, title: r.get(3)?,
                state: r.get(4)?, origin: r.get(5)?, created: r.get(6)? }))?.collect()
    }
    pub fn run(&self, id: &str) -> Option<Run> { self.runs().ok()?.into_iter().find(|r| r.id == id) }
    pub fn artifact_rows(&self) -> R<Vec<Artifact>> {
        self.c.prepare("SELECT id,name,size,sha,source,creator,created,session FROM artifacts ORDER BY created DESC")?
            .query_map([], |r| Ok(Artifact { id: r.get(0)?, name: r.get(1)?, size: r.get::<_, i64>(2)? as u64, sha256: r.get(3)?,
                source: r.get(4)?, creator: r.get(5)?, created: r.get(6)?, session: r.get(7)? }))?.collect()
    }
    pub fn excluded(&self, session: &str) -> bool {
        self.c.query_row("SELECT 1 FROM excluded WHERE session=?1", [session], |_| Ok(())).optional().ok().flatten().is_some()
    }
    pub fn audit(&self, device: &str, action: &str, target: &str, result: &str) {
        let _ = self.c.execute("INSERT INTO audit(ts,device,action,target,result) VALUES(?1,?2,?3,?4,?5)",
            params![now(), device, action, target, result]);
    }
}
