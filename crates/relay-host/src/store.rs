//! Collection and upkeep: organising, message search, attachments, settings, storage, backups and protected secrets.
use crate::api::{Auth, Fail, Res, catalog, chat_access, missing, record};
use crate::{App, Bus, db::now, files};
use axum::{Json, body::Body, extract::{Path, Query, State}, http::StatusCode};
use futures_util::StreamExt;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path as FsPath, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

fn s(e: impl std::fmt::Display) -> String { e.to_string() }
fn ok() -> Res { Ok(Json(json!({ "ok": true }))) }

// --- operating system services -------------------------------------------------------------------
/// Encrypt for the signed-in Windows user with DPAPI.
#[cfg(windows)]
fn dpapi(data: &[u8], seal: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out: CRYPT_INTEGER_BLOB = std::mem::zeroed();
        let (n, z) = (std::ptr::null(), std::ptr::null_mut());
        let r = if seal { CryptProtectData(&input, n, std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
            else { CryptUnprotectData(&input, z, std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if r == 0 { return None; }
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Some(v)
    }
}
pub fn protect(t: &str) -> Result<Vec<u8>, String> { dpapi(t.as_bytes(), true).ok_or("Windows couldn't protect this PC's credential.".into()) }
pub fn unprotect(b: &[u8]) -> Option<String> { String::from_utf8(dpapi(b, false)?).ok() }

pub fn job_for(child: &tokio::process::Child) -> Option<win32job::Job> {
    let job = win32job::Job::create().ok()?;
    let mut i = job.query_extended_limit_info().ok()?;
    i.limit_kill_on_job_close();
    job.set_extended_limit_info(&i).ok()?;
    job.assign_process(child.raw_handle()? as isize).ok()?;
    Some(job)
}
pub fn free_space(p: &FsPath) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let w: Vec<u16> = p.as_os_str().encode_wide().chain([0]).collect();
    let mut n = 0u64;
    let r = unsafe { windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(w.as_ptr(), &mut n, std::ptr::null_mut(), std::ptr::null_mut()) };
    (r != 0).then_some(n)
}
/// Leave the host room to keep its own records before accepting bulk data.
pub fn need_space(p: &FsPath) -> Result<(), String> {
    if free_space(p).is_some_and(|n| n < 300 << 20) { Err("The host's disk is almost full. Free some space, then try again.".into()) } else { Ok(()) }
}

// --- organising ---------------------------------------------------------------------------------
#[derive(Deserialize)] pub struct Org { pinned: Option<bool>, archived: Option<bool>, title: Option<String> }
/// Names, pins and archive state live in Relay only. The original transcript is never edited.
pub async fn organize(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(o): Json<Org>) -> Res {
    d.need("chats.organize")?;
    let is_run = a.db.lock().unwrap().run(&id).is_some();
    if is_run { if !a.run_visible(&d.0, &id) { return Err(missing("That chat doesn't exist.")); } } else { chat_access(&a, &d, &id)?; }
    let title = o.title.map(|t| t.chars().filter(|c| !c.is_control()).take(120).collect::<String>().trim().to_string());
    {
        let db = a.db.lock().unwrap();
        db.c.execute("INSERT INTO organize VALUES(?1,COALESCE(?2,0),COALESCE(?3,0),?4) ON CONFLICT(id) DO UPDATE SET pinned=COALESCE(?2,pinned), archived=COALESCE(?3,archived), title=COALESCE(?4,title)",
            params![id, o.pinned, o.archived, title])?;
        db.audit(&d.0.id, "chat.organize", &id, "ok");
    }
    let _ = a.bus.send(Bus::Policy);
    ok()
}
pub fn organized(a: &App) -> std::collections::HashMap<String, (bool, bool, Option<String>)> {
    let db = a.db.lock().unwrap();
    db.c.prepare("SELECT id,pinned,archived,title FROM organize").and_then(|mut q| q.query_map([], |r|
        Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get::<_, Option<String>>(3)?.filter(|t| !t.is_empty())))))?.collect()).unwrap_or_default()
}
pub async fn run_events(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("chats.read")?;
    if !a.run_visible(&d.0, &id) { return Err(missing("That session doesn't exist.")); }
    let db = a.db.lock().unwrap();
    let v: Vec<Value> = db.c.prepare("SELECT seq,kind,data,ts FROM events WHERE run=?1 ORDER BY seq DESC LIMIT 5000")?.query_map([&id], |r| {
        Ok(json!({ "seq": r.get::<_, i64>(0)?, "run": id, "kind": r.get::<_, String>(1)?, "data": serde_json::from_str::<Value>(&r.get::<_, String>(2)?).unwrap_or_default(), "ts": r.get::<_, i64>(3)? }))
    })?.collect::<Result<_, _>>()?;
    Ok(Json(json!(v.into_iter().rev().collect::<Vec<_>>())))
}

// --- message search -------------------------------------------------------------------------------
/// Rebuildable index of message text. Only chats that changed are read again.
pub async fn index_loop(a: App) {
    tokio::time::sleep(Duration::from_secs(3)).await;
    loop {
        if let Ok(all) = catalog(&a).await {
            let known: std::collections::HashMap<String, i64> = {
                let db = a.db.lock().unwrap();
                db.c.prepare("SELECT session,mtime FROM indexed").and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()).unwrap_or_default()
            };
            let mut present = std::collections::HashSet::new();
            for v in &all {
                let (Some(id), m) = (v["sessionId"].as_str(), v["lastModified"].as_i64().unwrap_or(1)) else { continue };
                present.insert(id.to_string());
                if known.get(id) == Some(&m) { continue; }
                let Ok(t) = a.worker.call("texts", json!({ "sessionId": id })).await else { continue };
                let _ = (|| -> rusqlite::Result<()> {
                    let mut db = a.db.lock().unwrap();
                    let tx = db.c.transaction()?;
                    tx.execute("DELETE FROM fts WHERE session=?1", [id])?;
                    for x in t.as_array().into_iter().flatten() {
                        tx.execute("INSERT INTO fts(session,uuid,role,body) VALUES(?1,?2,?3,?4)", params![id, x["uuid"].as_str(), x["role"].as_str(), x["text"].as_str()])?;
                    }
                    tx.execute("INSERT OR REPLACE INTO indexed VALUES(?1,?2)", params![id, m])?;
                    tx.commit()
                })();
                tokio::time::sleep(Duration::from_millis(100)).await; // stay in the background
            }
            // An empty listing is more likely a failed read than every chat vanishing.
            if !present.is_empty() {
                let db = a.db.lock().unwrap();
                for id in known.keys().filter(|k| !present.contains(*k)) {
                    let _ = db.c.execute("DELETE FROM fts WHERE session=?1", [id]);
                    let _ = db.c.execute("DELETE FROM indexed WHERE session=?1", [id]);
                }
            }
        }
        tokio::select! { _ = tokio::time::sleep(Duration::from_secs(60)) => {}, _ = a.reindex.notified() => {} }
    }
}
#[derive(Deserialize)] pub struct Q { q: String }
pub async fn search(State(a): State<App>, d: Auth, Query(q): Query<Q>) -> Res {
    d.need("chats.read")?;
    let total = catalog(&a).await?.len();
    let words: Vec<String> = q.q.split_whitespace().take(12).map(|w| format!("\"{}\"", w.replace('"', "\"\""))).collect();
    if words.is_empty() { return Ok(Json(json!({ "hits": [], "indexed": 0, "total": total }))); }
    let db = a.db.lock().unwrap();
    // Hidden chats are removed inside the query, so neither matches nor counts reveal them.
    let hide = if d.0.is_host() { "" } else { "AND session NOT IN (SELECT session FROM excluded)" };
    let hits: Vec<Value> = db.c.prepare(&format!("SELECT session,uuid,role,snippet(fts,3,'','','…',18) FROM fts WHERE fts MATCH ?1 {hide} ORDER BY rank LIMIT 60"))?
        .query_map([format!("{}*", words.join(" "))], |r| Ok(json!({ "session": r.get::<_, String>(0)?, "uuid": r.get::<_, Option<String>>(1)?, "role": r.get::<_, Option<String>>(2)?, "text": r.get::<_, String>(3)? })))?
        .collect::<Result<_, _>>()?;
    let sql = format!("SELECT count(*) FROM indexed WHERE 1 {hide}");
    let n: i64 = db.c.query_row(&sql, [], |r| r.get(0))?;
    let hidden: i64 = if d.0.is_host() { 0 } else { db.c.query_row("SELECT count(*) FROM excluded", [], |r| r.get(0))? };
    Ok(Json(json!({ "hits": hits, "indexed": n, "total": (total as i64 - hidden).max(n) })))
}

// --- attachments ----------------------------------------------------------------------------------
#[derive(Deserialize)] pub struct Att { uuid: String, index: String }
/// Recover an original attachment's bytes from the transcript.
pub async fn attachment(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(x): Json<Att>) -> Res {
    d.need("files.download")?; chat_access(&a, &d, &id)?;
    let tmp = a.data.join(format!("attachment-{}", uuid::Uuid::new_v4().simple()));
    let r = a.worker.call("attachment", json!({ "sessionId": id, "uuid": x.uuid, "index": x.index, "to": tmp })).await;
    let snap = r.and_then(|v| files::snapshot(&tmp, &a.data.join("artifacts")).map(|z| (v, z)));
    let _ = std::fs::remove_file(&tmp);
    let (v, (sha, size)) = snap?;
    Ok(Json(json!(record(&a, &d.0, clean(v["name"].as_str().unwrap_or("attachment")), sha, size, "Attachment in a chat".into(), Some(id))?)))
}
fn clean(n: &str) -> String {
    let t: String = n.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).take(150).collect();
    let t = t.trim().trim_matches('.').to_string();
    if t.is_empty() { "file".into() } else { t }
}
#[derive(Deserialize)] pub struct Named { name: String }
/// Files added to a draft. They reach Claude only when the host sends that draft.
pub async fn attach(State(a): State<App>, d: Auth, Query(q): Query<Named>, body: Body) -> Res {
    d.need("collab")?;
    need_space(&a.data)?;
    let tmp = a.data.join(format!("attach-{}", uuid::Uuid::new_v4().simple()));
    let r: Result<_, String> = async {
        let mut f = tokio::fs::File::create_new(&tmp).await.map_err(s)?;
        let (mut st, mut n) = (body.into_data_stream(), 0);
        while let Some(c) = st.next().await {
            let c = c.map_err(|_| "The upload was interrupted.".to_string())?;
            n += c.len();
            if n > 2 << 30 { return Err("Files can be up to 2 GB.".into()); }
            f.write_all(&c).await.map_err(s)?;
        }
        f.sync_all().await.map_err(s)?;
        drop(f);
        if n == 0 { return Err("That file is empty.".into()); }
        files::snapshot(&tmp, &a.data.join("artifacts"))
    }.await;
    let _ = std::fs::remove_file(&tmp);
    let (sha, size) = r?;
    Ok(Json(json!(record(&a, &d.0, clean(&q.name), sha, size, "Attached to a draft".into(), None)?)))
}
/// Any file can be handed to Claude as a real file: a copy under its own name, away from the stored original.
pub fn for_claude(a: &App, id: &str, sha: &str, name: &str) -> Option<PathBuf> {
    let to = a.data.join("for-claude").join(clean(id)).join(clean(name));
    std::fs::create_dir_all(to.parent()?).ok()?;
    std::fs::copy(a.data.join("artifacts").join(sha), &to).ok().map(|_| to)
}
/// Decide from the bytes, never from the name or a claimed type.
pub fn kind(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"), [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"), [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"), [b'%', b'P', b'D', b'F', ..] => Some("application/pdf"),
        _ if !b.is_empty() && std::str::from_utf8(b).is_ok_and(|t| !t.contains('\0')) => Some("text/plain"), _ => None,
    }
}

// --- remembered hosts, on this PC only --------------------------------------------------------------
#[derive(Deserialize)] pub struct Joined { base: String, name: String, #[serde(default)] token: String }
pub async fn joined(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let rows: Vec<(String, String, Vec<u8>)> = { let db = a.db.lock().unwrap(); db.c.prepare("SELECT base,name,secret FROM joined ORDER BY name")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()? };
    Ok(Json(json!(rows.into_iter().filter_map(|(b, n, x)| Some(json!({ "base": b, "name": n, "token": unprotect(&x)? }))).collect::<Vec<_>>())))
}
pub async fn set_joined(State(a): State<App>, d: Auth, Json(j): Json<Joined>) -> Res {
    d.need("admin")?;
    if j.token.is_empty() { a.db.lock().unwrap().c.execute("DELETE FROM joined WHERE base=?1", [j.base])?; }
    else { let x = protect(&j.token)?; a.db.lock().unwrap().c.execute("INSERT OR REPLACE INTO joined VALUES(?1,?2,?3)", params![j.base, j.name, x])?; }
    ok()
}

// --- settings, storage and audit ----------------------------------------------------------------------
pub fn settings(a: &App) -> Value {
    let mut v = json!({ "maxRuns": 3, "dailyBackup": true, "keepBackups": 5, "keepLogsDays": 30, "claudeApp": true });
    if let Some(Value::Object(o)) = a.db.lock().unwrap().meta("settings").and_then(|t| serde_json::from_str(&t).ok()) { for (k, x) in o { if v.get(&k).is_some() { v[&k] = x; } } }
    v
}
pub async fn get_settings(State(a): State<App>, d: Auth) -> Res { d.need("admin")?; Ok(Json(settings(&a))) }
pub async fn set_settings(State(a): State<App>, d: Auth, Json(p): Json<Value>) -> Res {
    d.need("admin")?;
    let mut cur = settings(&a);
    for (k, v) in p.as_object().ok_or("Those settings aren't valid.".to_string())? {
        let good = match k.as_str() {
            "maxRuns" => v.as_i64().is_some_and(|n| (1..=10).contains(&n)), "keepBackups" => v.as_i64().is_some_and(|n| (1..=30).contains(&n)),
            "keepLogsDays" => v.as_i64().is_some_and(|n| (1..=365).contains(&n)), "dailyBackup" | "claudeApp" => v.is_boolean(), _ => false,
        };
        if !good { return Err(format!("{k} isn't a valid setting or value.").into()); }
        cur[k] = v.clone();
    }
    {
        let db = a.db.lock().unwrap();
        db.c.execute("INSERT OR REPLACE INTO meta VALUES('settings',?1)", [cur.to_string()])?;
        db.audit(&d.0.id, "settings.change", "", "ok");
    }
    if p.get("claudeApp").is_some() { crate::desk::sync(&a)?; }
    Ok(Json(cur))
}
pub async fn audit(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let db = a.db.lock().unwrap();
    let v: Vec<Value> = db.c.prepare("SELECT a.ts,COALESCE(d.name,'Removed device'),a.action,a.target,a.result FROM audit a LEFT JOIN devices d ON d.id=a.device ORDER BY a.id DESC LIMIT 300")?
        .query_map([], |r| Ok(json!({ "ts": r.get::<_, i64>(0)?, "by": r.get::<_, String>(1)?, "action": r.get::<_, String>(2)?, "target": r.get::<_, String>(3)?, "result": r.get::<_, String>(4)? })))?.collect::<Result<_, _>>()?;
    Ok(Json(json!(v)))
}
fn dir_size(p: &FsPath) -> u64 { walkdir::WalkDir::new(p).into_iter().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum() }
pub async fn storage(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    Ok(Json(json!({ "folder": a.data, "downloads": dir_size(&a.data.join("artifacts")), "logs": dir_size(&a.data.join("logs")), "backups": dir_size(&a.data.join("backups")),
        "database": std::fs::metadata(a.data.join("relay.db")).map(|m| m.len()).unwrap_or(0), "free": free_space(&a.data) })))
}
pub async fn rebuild_index(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    a.db.lock().unwrap().c.execute_batch("DELETE FROM fts; DELETE FROM indexed;")?;
    a.reindex.notify_one();
    ok()
}
pub async fn remove_artifact(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("admin")?;
    let db = a.db.lock().unwrap();
    let art = db.artifact_rows()?.into_iter().find(|x| x.id == id).ok_or_else(|| missing("That download doesn't exist."))?;
    db.c.execute("DELETE FROM artifacts WHERE id=?1", [&id])?;
    let shared: i64 = db.c.query_row("SELECT count(*) FROM artifacts WHERE sha=?1", [&art.sha256], |r| r.get(0))?;
    if shared == 0 { let _ = std::fs::remove_file(a.data.join("artifacts").join(&art.sha256)); } // a download in progress keeps its open handle
    db.audit(&d.0.id, "artifact.delete", &art.name, "ok");
    ok()
}

// --- backups --------------------------------------------------------------------------------------
fn make_backup(a: &App, with_files: bool, auto: bool) -> Result<PathBuf, String> {
    need_space(&a.data)?;
    let dir = a.data.join("backups");
    std::fs::create_dir_all(&dir).map_err(s)?;
    let tmp = a.data.join(format!("backup-{}.db", uuid::Uuid::new_v4().simple()));
    let name = format!("{}-{}", if auto { "daily" } else { "manual" }, now());
    let part = dir.join(format!("{name}.partial"));
    let r = (|| -> Result<PathBuf, String> {
        a.db.lock().unwrap().c.execute("VACUUM INTO ?1", [tmp.to_string_lossy()]).map_err(s)?;
        {
            // Credentials and the rebuildable index stay out of backups.
            let c = rusqlite::Connection::open(&tmp).map_err(s)?;
            c.execute_batch("DELETE FROM joined; DELETE FROM invites; UPDATE devices SET token_hash=id; DELETE FROM fts; DELETE FROM indexed; VACUUM;").map_err(s)?;
        }
        let mut z = zip::ZipWriter::new(std::fs::File::create_new(&part).map_err(s)?);
        let opt = zip::write::SimpleFileOptions::default().large_file(true);
        let mut list = serde_json::Map::new();
        let mut put = |z: &mut zip::ZipWriter<std::fs::File>, p: &FsPath, n: String| -> Result<(), String> {
            let b = std::fs::read(p).map_err(s)?;
            z.start_file(&n, opt).map_err(s)?;
            std::io::Write::write_all(z, &b).map_err(s)?;
            list.insert(n, json!(files::hash_bytes(&b)));
            Ok(())
        };
        put(&mut z, &tmp, "relay.db".into())?;
        if with_files {
            for art in a.db.lock().unwrap().artifact_rows().map_err(s)?.into_iter().map(|x| x.sha256).collect::<std::collections::BTreeSet<_>>() {
                let p = a.data.join("artifacts").join(&art);
                if p.is_file() { put(&mut z, &p, format!("artifacts/{art}"))?; }
            }
        }
        z.start_file("manifest.json", opt).map_err(s)?;
        std::io::Write::write_all(&mut z, json!({ "app": "claude-relay", "schema": crate::db::SCHEMA, "created": now(), "files": list }).to_string().as_bytes()).map_err(s)?;
        z.finish().map_err(s)?.sync_all().map_err(s)?;
        let dest = dir.join(format!("{name}.zip"));
        std::fs::rename(&part, &dest).map_err(s)?;
        Ok(dest)
    })();
    let _ = (std::fs::remove_file(&tmp), std::fs::remove_file(&part));
    r
}
/// Check every byte before anything is staged.
fn verify(p: &FsPath) -> Result<zip::ZipArchive<std::fs::File>, String> {
    let bad = |_| "That isn't a complete Claude Relay backup.".to_string();
    let mut z = zip::ZipArchive::new(std::fs::File::open(p).map_err(|_| "That backup file can't be opened.".to_string())?).map_err(|e| bad(s(e)))?;
    let m: Value = serde_json::from_reader(z.by_name("manifest.json").map_err(|e| bad(s(e)))?).map_err(|e| bad(s(e)))?;
    if m["app"] != "claude-relay" || m["schema"].as_i64().is_none_or(|v| v > crate::db::SCHEMA) { return Err("That backup was made by a newer version of Relay.".into()); }
    let list = m["files"].as_object().filter(|o| o.contains_key("relay.db")).ok_or_else(|| bad(String::new()))?;
    for (n, h) in list {
        let named = n == "relay.db" || n.strip_prefix("artifacts/").is_some_and(|x| x.len() == 64 && x.bytes().all(|c| c.is_ascii_hexdigit()) && h == x);
        let mut d = <sha2::Sha256 as sha2::Digest>::new();
        let mut f = z.by_name(n).map_err(|e| bad(s(e)))?;
        let mut buf = vec![0; 256 * 1024];
        loop { let k = std::io::Read::read(&mut f, &mut buf).map_err(|e| bad(s(e)))?; if k == 0 { break; } sha2::Digest::update(&mut d, &buf[..k]); }
        if !named || h.as_str() != Some(hex::encode(sha2::Digest::finalize(d)).as_str()) { return Err("That backup is damaged, so nothing was changed.".into()); }
    }
    Ok(z)
}
pub async fn backups(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let mut v: Vec<Value> = std::fs::read_dir(a.data.join("backups")).into_iter().flatten().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "zip"))
        .filter_map(|e| { let n = e.file_name().to_string_lossy().into_owned(); let ts: i64 = n.trim_end_matches(".zip").rsplit('-').next()?.parse().ok()?; Some(json!({ "name": n, "path": e.path(), "size": e.metadata().ok()?.len(), "created": ts })) }).collect();
    v.sort_by_key(|x| -x["created"].as_i64().unwrap_or(0));
    Ok(Json(json!(v)))
}
pub async fn backup_now(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let b = a.clone();
    let p = tokio::task::spawn_blocking(move || { let p = make_backup(&b, true, false)?; verify(&p)?; Ok::<_, String>(p) }).await.map_err(s)??;
    a.db.lock().unwrap().audit(&d.0.id, "backup.create", "", "ok");
    Ok(Json(json!({ "path": p })))
}
#[derive(Deserialize)] pub struct Restore { path: String }
/// Stage a verified backup. It replaces the current records the next time Relay starts.
pub async fn restore(State(a): State<App>, d: Auth, Json(r): Json<Restore>) -> Res {
    d.need("admin")?;
    let b = a.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut z = verify(FsPath::new(r.path.trim().trim_matches('"')))?;
        let stage = b.data.join("restore.partial");
        std::io::copy(&mut z.by_name("relay.db").map_err(s)?, &mut std::fs::File::create(&stage).map_err(s)?).map_err(s)?;
        {
            // Access is always today's: a restore can't bring back a removed person or reveal a hidden chat.
            let g = b.db.lock().unwrap();
            let c = rusqlite::Connection::open(&stage).map_err(s)?;
            c.execute("ATTACH ?1 AS live", [b.data.join("relay.db").to_string_lossy()]).map_err(s)?;
            c.execute_batch("DELETE FROM devices; INSERT INTO devices SELECT * FROM live.devices; DELETE FROM invites; DELETE FROM joined; INSERT INTO joined SELECT * FROM live.joined;
                INSERT OR IGNORE INTO excluded SELECT * FROM live.excluded; INSERT OR REPLACE INTO meta SELECT * FROM live.meta WHERE k='host_id';").map_err(s)?;
            drop(g);
        }
        std::fs::create_dir_all(b.data.join("artifacts")).map_err(s)?;
        for i in 0..z.len() {
            let mut f = z.by_index(i).map_err(s)?;
            let Some(h) = f.name().map_err(s)?.strip_prefix("artifacts/").map(str::to_string) else { continue };
            let dest = b.data.join("artifacts").join(&h);
            if h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit()) && !dest.exists() {
                let t = b.data.join("artifacts").join(format!("{h}.partial"));
                std::io::copy(&mut f, &mut std::fs::File::create(&t).map_err(s)?).map_err(s)?;
                std::fs::rename(&t, &dest).map_err(s)?;
            }
        }
        std::fs::rename(&stage, b.data.join("restore.ready")).map_err(s)
    }).await.map_err(s)??;
    a.db.lock().unwrap().audit(&d.0.id, "backup.restore", "", "staged");
    ok()
}
/// Runs before the database opens. The replaced records are kept beside it.
pub fn apply_restore(data: &FsPath) -> Result<(), String> {
    let ready = data.join("restore.ready");
    if !ready.is_file() { return Ok(()); }
    let db = data.join("relay.db");
    if db.exists() {
        let c = rusqlite::Connection::open(&db).map_err(s)?;
        let _ = c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(c);
        std::fs::rename(&db, data.join("relay.before-restore.db")).map_err(s)?;
    }
    for x in ["relay.db-wal", "relay.db-shm"] { let _ = std::fs::remove_file(data.join(x)); }
    std::fs::rename(&ready, &db).map_err(s)
}
pub async fn upkeep_loop(a: App) {
    loop {
        tokio::time::sleep(Duration::from_secs(600)).await;
        let set = settings(&a);
        let mut daily: Vec<(i64, PathBuf)> = std::fs::read_dir(a.data.join("backups")).into_iter().flatten().flatten()
            .filter_map(|e| Some((e.file_name().to_str()?.strip_prefix("daily-")?.strip_suffix(".zip")?.parse().ok()?, e.path()))).collect();
        daily.sort();
        if set["dailyBackup"] == true && daily.last().is_none_or(|x| x.0 < now() - 86_400_000) {
            let b = a.clone();
            let _ = tokio::task::spawn_blocking(move || make_backup(&b, false, true)).await;
        }
        let keep = set["keepBackups"].as_u64().unwrap_or(5) as usize; // only automatic backups are ever pruned
        while daily.len() > keep { let _ = std::fs::remove_file(daily.remove(0).1); }
        let old = Duration::from_secs(86_400 * set["keepLogsDays"].as_u64().unwrap_or(30));
        for e in std::fs::read_dir(a.data.join("logs")).into_iter().flatten().flatten() {
            if e.metadata().and_then(|m| m.modified()).is_ok_and(|m| m.elapsed().is_ok_and(|x| x > old)) { let _ = std::fs::remove_file(e.path()); }
        }
    }
}

// --- controls that belong to the desktop app ------------------------------------------------------------
#[derive(Deserialize)] pub struct ShellReq { action: String, #[serde(default)] args: Value }
pub async fn shell(State(a): State<App>, d: Auth, Json(r): Json<ShellReq>) -> Res {
    d.need("admin")?;
    let f = a.shell.get().cloned().ok_or(Fail(StatusCode::NOT_IMPLEMENTED, "This is available in the installed app.".into()))?;
    Ok(Json(tokio::task::spawn_blocking(move || f(&r.action, r.args)).await.map_err(s)??))
}
