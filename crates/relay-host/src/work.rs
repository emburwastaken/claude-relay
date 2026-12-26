//! Project work: live file documents, uploads, file management, archives, Git and builds.
use crate::api::{Auth, Fail, Loc, Res, locate, missing, record, root_path};
use crate::{App, Bus, b64, db::{Device, now}, files};
use axum::{Json, body::Body, extract::{Path, Query, State}, http::StatusCode, response::{IntoResponse, Response}};
use futures_util::StreamExt;
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path as FsPath, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use yrs::{GetString, Text, Transact};

fn s(e: impl std::fmt::Display) -> String { e.to_string() }

// --- live file documents -----------------------------------------------------------------------
struct FileDoc { root: String, path: String, base: String, crlf: bool }

fn row(app: &App, doc: &str) -> Option<FileDoc> {
    app.db.lock().unwrap().c.query_row("SELECT root,path,base,crlf FROM filedocs WHERE doc=?1", [doc],
        |r| Ok(FileDoc { root: r.get(0)?, path: r.get(1)?, base: r.get(2)?, crlf: r.get(3)? })).optional().ok().flatten()
}
/// Who may read or change a collaborative document. Checked for every update and every delivery.
pub fn doc_access(app: &App, d: &Device, doc: &str, write: bool) -> bool {
    if doc.starts_with("file-") {
        let Some(f) = row(app, doc) else { return false };
        return d.can(if write { "files.write" } else { "files.read" }) && (d.is_host() || locate(app, d, &f.root, &f.path, write).is_ok());
    }
    if !d.can("collab") { return false; }
    if d.is_host() { return true; }
    if let Some(sid) = doc.strip_prefix("chat-") { return !app.db.lock().unwrap().excluded(sid); }
    if let Some(run) = doc.strip_prefix("run-") { return app.run_visible(d, run); }
    true
}
fn text_of(app: &App, doc: &str) -> Result<String, String> {
    app.with_draft(doc, |d| { let t = d.doc.get_or_insert_text("t"); t.get_string(&d.doc.transact()) })
}
/// Replace only the part that differs, so carets elsewhere in the file stay put.
fn set_text(app: &App, doc: &str, new: &str) -> Result<(), String> {
    let up = app.with_draft(doc, |d| {
        let t = d.doc.get_or_insert_text("t");
        let mut txn = d.doc.transact_mut();
        let old = t.get_string(&txn);
        if old == new { return None; }
        let pre: usize = old.chars().zip(new.chars()).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum();
        let suf: usize = old[pre..].chars().rev().zip(new[pre..].chars().rev()).take_while(|(a, b)| a == b).map(|(a, _)| a.len_utf8()).sum();
        let (del, ins) = (old.len() - pre - suf, &new[pre..new.len() - suf]);
        if del > 0 { t.remove_range(&mut txn, pre as u32, del as u32); }
        if !ins.is_empty() { t.insert(&mut txn, pre as u32, ins); }
        Some(txn.encode_update_v1())
    })?;
    if let Some(u) = up { app.live("files.read", None, json!({ "t": "doc", "doc": doc, "update": b64(&u) })); }
    Ok(())
}
enum Loaded { Text { lf: String, crlf: bool, hash: String }, Other(Value) }
fn load(p: &FsPath) -> Result<Loaded, String> {
    let m = std::fs::metadata(p).map_err(|_| "That file no longer exists.".to_string())?;
    if !m.is_file() { return Err("That isn't a file.".into()); }
    if m.len() > files::MAX_TEXT { return Ok(Loaded::Other(json!({ "kind": "large", "size": m.len() }))); }
    let b = std::fs::read(p).map_err(s)?;
    let hash = files::hash_bytes(&b);
    let Ok(t) = String::from_utf8(b) else { return Ok(Loaded::Other(json!({ "kind": "binary", "size": m.len() }))) };
    if t.contains('\0') { return Ok(Loaded::Other(json!({ "kind": "binary", "size": m.len() }))); }
    let (cr, lf, pairs) = (t.matches('\r').count(), t.matches('\n').count(), t.matches("\r\n").count());
    if cr != pairs || (pairs != 0 && pairs != lf) { return Ok(Loaded::Other(json!({ "kind": "mixed", "size": m.len() }))); }
    Ok(Loaded::Text { crlf: pairs > 0, lf: t.replace("\r\n", "\n"), hash })
}
fn render(lf: &str, crlf: bool) -> String { if crlf { lf.replace('\n', "\r\n") } else { lf.into() } }

/// Bring a document up to date with the disk. Unsaved edits are never overwritten.
fn sync(app: &App, doc: &str, f: &FileDoc, p: &FsPath) -> Result<Value, Fail> {
    let (lf, crlf, hash) = match load(p)? { Loaded::Text { lf, crlf, hash } => (lf, crlf, hash), Loaded::Other(v) => return Ok(v) };
    let mine = files::hash_bytes(render(&text_of(app, doc)?, f.crlf).as_bytes());
    let mut dirty = mine != f.base;
    let mut conflict = false;
    if hash != f.base {
        if dirty && mine != hash { conflict = true; } else {
            set_text(app, doc, &lf)?;
            app.db.lock().unwrap().c.execute("UPDATE filedocs SET base=?2,crlf=?3 WHERE doc=?1", params![doc, hash, crlf])?;
            dirty = false;
        }
    }
    Ok(json!({ "kind": "text", "doc": doc, "dirty": dirty, "conflict": conflict, "disk": hash, "private": files::is_secret(&root_path(app, &f.root)?, p) }))
}
pub async fn open(State(a): State<App>, d: Auth, Json(l): Json<Loc>) -> Res {
    d.need("files.read")?;
    let p = locate(&a, &d.0, &l.root, &l.path, false)?;
    let doc = format!("file-{}", &files::hash_bytes(format!("{}|{}", l.root, p.to_string_lossy().to_lowercase()).as_bytes())[..40]);
    static OPEN: std::sync::Mutex<()> = std::sync::Mutex::new(()); // two people opening at once must seed one document
    let _g = OPEN.lock().unwrap();
    let f = match row(&a, &doc) {
        Some(f) => f,
        None => {
            let (lf, crlf, hash) = match load(&p)? { Loaded::Text { lf, crlf, hash } => (lf, crlf, hash), Loaded::Other(v) => return Ok(Json(v)) };
            a.db.lock().unwrap().c.execute("INSERT INTO filedocs VALUES(?1,?2,?3,?4,?5)", params![doc, l.root, l.path, hash, crlf])?;
            set_text(&a, &doc, &lf)?;
            FileDoc { root: l.root, path: l.path, base: hash, crlf }
        }
    };
    let mut v = sync(&a, &doc, &f, &p)?;
    v["canWrite"] = json!(doc_access(&a, &d.0, &doc, true));
    Ok(Json(v))
}
#[derive(Deserialize)] pub struct DocQ { doc: String }
fn doc_path(a: &App, d: &Device, doc: &str, write: bool) -> Result<(FileDoc, PathBuf), Fail> {
    if !d.can(if write { "files.write" } else { "files.read" }) { return Err(crate::api::denied()); }
    let f = row(a, doc).ok_or_else(|| missing("That file isn't open."))?;
    let p = locate(a, d, &f.root, &f.path, write)?;
    Ok((f, p))
}
pub async fn state(State(a): State<App>, d: Auth, Query(q): Query<DocQ>) -> Res {
    let (f, p) = doc_path(&a, &d.0, &q.doc, false)?;
    Ok(Json(sync(&a, &q.doc, &f, &p)?))
}
#[derive(Deserialize)] pub struct SaveDoc { doc: String, #[serde(default)] resolve: String, #[serde(default)] disk: String }
pub async fn save(State(a): State<App>, d: Auth, Json(b): Json<SaveDoc>) -> Result<Response, Fail> {
    let (f, p) = doc_path(&a, &d.0, &b.doc, true)?;
    if b.resolve == "disk" {
        if let Loaded::Text { lf, crlf, hash } = load(&p)? {
            set_text(&a, &b.doc, &lf)?;
            a.db.lock().unwrap().c.execute("UPDATE filedocs SET base=?2,crlf=?3 WHERE doc=?1", params![b.doc, hash, crlf])?;
        }
        return Ok(Json(json!({ "ok": true })).into_response());
    }
    let out = render(&text_of(&a, &b.doc)?, f.crlf);
    // "Keep ours" still only replaces the exact disk version the person was shown.
    let base = if b.resolve == "ours" { b.disk.as_str() } else { f.base.as_str() };
    let r = { let _g = crate::api::SAVES.lock().unwrap(); files::save(&p, out.as_bytes(), Some(base))? };
    a.db.lock().unwrap().audit(&d.0.id, "file.write", &f.path, if matches!(r, files::Save::Ok(_)) { "ok" } else { "conflict" });
    match r {
        files::Save::Ok(h) => {
            a.db.lock().unwrap().c.execute("UPDATE filedocs SET base=?2 WHERE doc=?1", params![b.doc, h])?;
            a.live("files.read", None, json!({ "t": "saved", "doc": b.doc, "by": d.0.name }));
            Ok(Json(json!({ "ok": true })).into_response())
        }
        files::Save::Conflict(cur) => Ok((StatusCode::CONFLICT, Json(json!({ "error": "This file changed on disk. Your edits are still here.", "disk": cur }))).into_response()),
    }
}

// --- uploads and file management -----------------------------------------------------------------
#[derive(Deserialize)] pub struct Up { root: String, path: String, #[serde(default)] replace: bool }
pub async fn upload(State(a): State<App>, d: Auth, Query(q): Query<Up>, body: Body) -> Res {
    const MAX: u64 = 2 * 1024 * 1024 * 1024;
    d.need("files.manage")?;
    let p = locate(&a, &d.0, &q.root, &q.path, true)?;
    crate::store::need_space(p.parent().unwrap_or(&p))?;
    if p.is_dir() { return Err("A folder already has that name.".to_string().into()); }
    if p.exists() && !q.replace { return Err(Fail(StatusCode::CONFLICT, "A file with that name already exists.".into())); }
    let tmp = p.with_file_name(format!(".relay-{}.tmp", uuid::Uuid::new_v4().simple()));
    let work = async {
        let mut f = tokio::fs::File::create_new(&tmp).await.map_err(s)?;
        let (mut st, mut n) = (body.into_data_stream(), 0u64);
        while let Some(c) = st.next().await {
            let c = c.map_err(|_| "The upload was interrupted.".to_string())?;
            n += c.len() as u64;
            if n > MAX { return Err("Files can be up to 2 GB.".to_string()); }
            f.write_all(&c).await.map_err(|e| if e.kind() == std::io::ErrorKind::StorageFull { "The host's disk is full.".to_string() } else { s(e) })?;
        }
        f.sync_all().await.map_err(s)?;
        drop(f);
        if !a.db.lock().unwrap().device(&d.0.id).is_some_and(|x| x.can("files.manage")) { return Err("Access was removed during the upload.".into()); }
        if p.exists() { trash::delete(&p).map_err(s)?; } // the replaced file stays recoverable
        std::fs::rename(&tmp, &p).map_err(s)?;
        Ok(n)
    };
    let r = work.await;
    let _ = std::fs::remove_file(&tmp);
    let n = r?;
    a.db.lock().unwrap().audit(&d.0.id, "file.upload", &q.path, "ok");
    a.live("files.read", None, json!({ "t": "files", "root": q.root }));
    Ok(Json(json!({ "size": n })))
}
#[derive(Deserialize)] pub struct Op { op: String, root: String, path: String, #[serde(default)] to: String }
pub async fn manage(State(a): State<App>, d: Auth, Json(o): Json<Op>) -> Res {
    d.need("files.manage")?;
    if o.path.is_empty() { return Err("Choose a file or folder first.".to_string().into()); }
    let p = locate(&a, &d.0, &o.root, &o.path, true)?;
    // A folder that holds protected or secret files can't be moved or deleted around the guard.
    let guard = |p: &FsPath| -> Result<(), Fail> {
        if d.0.is_host() || !p.is_dir() { return Ok(()); }
        let base = root_path(&a, &o.root)?;
        for e in walkdir::WalkDir::new(p).into_iter().flatten().take(100_000) {
            if files::is_protected(&base, e.path()) || files::is_secret(&base, e.path()) { return Err(Fail(StatusCode::FORBIDDEN, "That folder contains files only the host can change.".into())); }
        }
        Ok(())
    };
    match o.op.as_str() {
        "mkdir" => std::fs::create_dir(&p).map_err(s)?,
        "rename" => {
            guard(&p)?;
            let to = locate(&a, &d.0, &o.root, &o.to, true)?;
            if o.to.is_empty() || to.exists() { return Err(Fail(StatusCode::CONFLICT, "Something already has that name.".into())); }
            std::fs::rename(&p, &to).map_err(s)?;
        }
        "delete" => { guard(&p)?; trash::delete(&p).map_err(|_| "The Recycle Bin couldn't take this item, so nothing was deleted.".to_string())?; }
        _ => return Err("Unknown action.".to_string().into()),
    }
    a.db.lock().unwrap().audit(&d.0.id, &format!("file.{}", o.op), &o.path, "ok");
    a.live("files.read", None, json!({ "t": "files", "root": o.root }));
    Ok(Json(json!({ "ok": true })))
}

const SKIP: &[&str] = &[".git", "node_modules", "target", ".gradle", "bin", "obj", "__pycache__", ".relay-data"];
pub async fn archive(State(a): State<App>, d: Auth, Json(l): Json<Loc>) -> Res {
    d.need("files.download")?; d.need("files.read")?;
    let base = root_path(&a, &l.root)?.canonicalize().map_err(s)?;
    let dir = locate(&a, &d.0, &l.root, &l.path, false)?;
    crate::store::need_space(&a.data)?;
    let store = a.data.join("artifacts");
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or("project".into());
    let tmp = a.data.join(format!("archive-{}", uuid::Uuid::new_v4().simple()));
    let t2 = tmp.clone();
    let r = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let mut z = zip::ZipWriter::new(std::fs::File::create_new(&t2).map_err(s)?);
        let opt = zip::write::SimpleFileOptions::default().large_file(true);
        let (mut n, mut bytes) = (0, 0u64);
        for e in walkdir::WalkDir::new(&dir).into_iter().filter_entry(|e| e.depth() == 0 || !(e.file_type().is_dir() && SKIP.contains(&e.file_name().to_string_lossy().as_ref()))) {
            let e = e.map_err(s)?;
            if !e.file_type().is_file() || files::is_secret(&base, e.path()) { continue; }
            n += 1; bytes += e.metadata().map_err(s)?.len();
            if n > 50_000 || bytes > 2 << 30 { return Err("That folder is too large to archive (50,000 files or 2 GB).".into()); }
            z.start_file(e.path().strip_prefix(&dir).map_err(s)?.to_string_lossy().replace('\\', "/"), opt).map_err(s)?;
            std::io::copy(&mut std::fs::File::open(e.path()).map_err(s)?, &mut z).map_err(s)?;
        }
        z.finish().map_err(s)?.sync_all().map_err(s)?;
        files::snapshot(&t2, &store).map(|(h, len)| (h, len, n))
    }).await.map_err(s)?;
    let _ = std::fs::remove_file(&tmp);
    let (sha, size, n) = r?;
    Ok(Json(json!(record(&a, &d.0, format!("{name}.zip"), sha, size, format!("Folder archive, {n} files, without build and dependency folders"), None)?)))
}

// --- Git -------------------------------------------------------------------------------------
async fn git(dir: &FsPath, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut c = tokio::process::Command::new("git");
    // Repository settings must not launch helper programs when someone only looks at a status or diff.
    c.args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false"]).args(args).current_dir(dir)
        .env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)] c.creation_flags(0x0800_0000);
    let o = tokio::time::timeout(Duration::from_secs(60), c.output()).await.map_err(|_| "Git took too long.".to_string())?.map_err(|_| "Git isn't installed on the host.".to_string())?;
    if o.status.success() { Ok(o.stdout) } else { Err(String::from_utf8_lossy(&o.stderr).trim().chars().take(600).collect()) }
}
#[derive(Deserialize)] pub struct RootQ { root: String }
pub async fn git_status(State(a): State<App>, d: Auth, Query(q): Query<RootQ>) -> Res {
    d.need("files.read")?;
    let dir = root_path(&a, &q.root)?;
    let Ok(top) = git(&dir, &["rev-parse", "--show-prefix"]).await else { return Ok(Json(json!({ "repo": false }))) };
    let prefix = String::from_utf8_lossy(&top).trim().to_string();
    let raw = String::from_utf8_lossy(&git(&dir, &["status", "--porcelain=v1", "-z", "-uall", "--no-renames", "--", "."]).await?).into_owned();
    let list: Vec<Value> = raw.split('\0').filter(|x| x.len() > 3).take(2000).filter_map(|x| {
        let p = x[3..].strip_prefix(&prefix)?;
        locate(&a, &d.0, &q.root, p, false).ok()?;
        Some(json!({ "status": x[..2].trim(), "path": p }))
    }).collect();
    let branch = git(&dir, &["branch", "--show-current"]).await.map(|b| String::from_utf8_lossy(&b).trim().to_string()).unwrap_or_default();
    Ok(Json(json!({ "repo": true, "branch": branch, "changes": list })))
}
pub async fn git_diff(State(a): State<App>, d: Auth, Query(l): Query<Loc>) -> Res {
    d.need("files.read")?;
    let p = locate(&a, &d.0, &l.root, &l.path, false)?;
    let dir = root_path(&a, &l.root)?;
    let mut t = git(&dir, &["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", &format!(":(literal){}", l.path)]).await.unwrap_or_default();
    if t.is_empty() && let Ok(Loaded::Text { lf, .. }) = load(&p) { t = lf.lines().map(|x| format!("+{x}\n")).collect::<String>().into_bytes(); }
    let cut = t.len() > 500_000;
    t.truncate(500_000);
    Ok(Json(json!({ "diff": String::from_utf8_lossy(&t), "truncated": cut })))
}
#[derive(Deserialize)] pub struct Commit { root: String, paths: Vec<String>, message: String }
pub async fn git_commit(State(a): State<App>, d: Auth, Json(c): Json<Commit>) -> Res {
    d.need("dev.git")?;
    if c.paths.is_empty() || c.message.trim().is_empty() { return Err("Choose files and write a message.".to_string().into()); }
    let dir = root_path(&a, &c.root)?;
    for p in &c.paths { locate(&a, &d.0, &c.root, p, true)?; }
    let lit: Vec<String> = c.paths.iter().map(|p| format!(":(literal){p}")).collect();
    let mut add = vec!["add", "--"]; add.extend(lit.iter().map(String::as_str));
    git(&dir, &add).await?;
    // Naming the paths keeps anything the host had already staged out of this commit.
    let mut com = vec!["commit", "-m", c.message.trim(), "--"]; com.extend(lit.iter().map(String::as_str));
    git(&dir, &com).await?;
    let rev = String::from_utf8_lossy(&git(&dir, &["rev-parse", "--short", "HEAD"]).await?).trim().to_string();
    a.db.lock().unwrap().audit(&d.0.id, "git.commit", &rev, "ok");
    a.live("files.read", None, json!({ "t": "files", "root": c.root }));
    Ok(Json(json!({ "revision": rev })))
}

// --- builds ------------------------------------------------------------------------------------
pub async fn suggest(State(a): State<App>, d: Auth, Query(q): Query<RootQ>) -> Res {
    d.need("admin")?;
    let r = root_path(&a, &q.root)?;
    let mut v = vec![];
    let mut add = |n: &str, c: &str, o: &str| v.push(json!({ "name": n, "command": c, "outputs": o }));
    if r.join("gradlew.bat").is_file() { add("Gradle build", "gradlew.bat build", "build/libs/*.jar"); }
    if std::fs::read_to_string(r.join("package.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|j| j["scripts"]["build"].is_string()) { add("npm build", "npm run build", "dist/**/*"); }
    if r.join("Cargo.toml").is_file() { add("Cargo release", "cargo build --release", "target/release/*.exe"); }
    if std::fs::read_dir(&r).is_ok_and(|d| d.flatten().any(|e| matches!(e.path().extension().and_then(|x| x.to_str()), Some("sln" | "slnx" | "csproj")))) { add(".NET release", "dotnet build -c Release", "**/bin/Release/**/*.dll"); }
    Ok(Json(json!(v)))
}
#[derive(Deserialize)] pub struct Cfg { root: String, name: String, command: String, outputs: String }
pub async fn add_config(State(a): State<App>, d: Auth, Json(c): Json<Cfg>) -> Res {
    d.need("admin")?; // the command line itself is always the host's choice
    root_path(&a, &c.root)?;
    if c.name.trim().is_empty() || c.command.trim().is_empty() || c.outputs.trim().is_empty() { return Err("Fill in the name, command and expected output.".to_string().into()); }
    for p in c.outputs.split(';') { if p.contains("..") || FsPath::new(p.trim()).is_absolute() || p.contains(':') || glob::Pattern::new(p.trim()).is_err() { return Err("Output patterns must stay inside the project folder.".to_string().into()); } }
    let id = uuid::Uuid::new_v4().to_string();
    let db = a.db.lock().unwrap();
    db.c.execute("INSERT INTO build_cfg VALUES(?1,?2,?3,?4,?5)", params![id, c.root, c.name.trim(), c.command.trim(), c.outputs.trim()])?;
    db.audit(&d.0.id, "build.configure", &c.name, "ok");
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "id": id })))
}
pub async fn remove_config(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("admin")?;
    a.db.lock().unwrap().c.execute("DELETE FROM build_cfg WHERE id=?1", [id])?;
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}
pub async fn builds(State(a): State<App>, d: Auth) -> Res {
    d.need("dev.build")?;
    let db = a.db.lock().unwrap();
    let cfg: Vec<Value> = db.c.prepare("SELECT b.id,b.name,b.command,b.outputs,r.name FROM build_cfg b JOIN roots r ON r.id=b.root ORDER BY r.name,b.name")?
        .query_map([], |r| Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "command": r.get::<_, String>(2)?, "outputs": r.get::<_, String>(3)?, "folder": r.get::<_, String>(4)? })))?.collect::<Result<_, _>>()?;
    let list: Vec<Value> = db.c.prepare("SELECT id,cfg,name,state,started,ended,by,rev,outputs,note FROM builds ORDER BY started DESC LIMIT 50")?
        .query_map([], |r| Ok(json!({ "id": r.get::<_, String>(0)?, "config": r.get::<_, String>(1)?, "name": r.get::<_, String>(2)?, "state": r.get::<_, String>(3)?, "started": r.get::<_, i64>(4)?, "ended": r.get::<_, Option<i64>>(5)?,
            "by": r.get::<_, String>(6)?, "revision": r.get::<_, String>(7)?, "outputs": serde_json::from_str::<Value>(&r.get::<_, String>(8)?).unwrap_or_default(), "note": r.get::<_, String>(9)? })))?.collect::<Result<_, _>>()?;
    Ok(Json(json!({ "configs": cfg, "builds": list })))
}
pub async fn start_build(State(a): State<App>, d: Auth, Path(cfg): Path<String>) -> Res {
    d.need("dev.build")?;
    let (root, name, command, outputs): (String, String, String, String) = a.db.lock().unwrap().c.query_row("SELECT root,name,command,outputs FROM build_cfg WHERE id=?1", [&cfg], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|_| missing("That build no longer exists."))?;
    let dir = root_path(&a, &root)?;
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = std::sync::Arc::new(tokio::sync::Notify::new());
    {
        let mut g = a.building.lock().unwrap(); // one build per folder: outputs and caches are shared
        if g.values().any(|(r, _)| *r == root) { return Err(Fail(StatusCode::CONFLICT, "Another build is already running in this folder.".into())); }
        g.insert(id.clone(), (root.clone(), cancel.clone()));
    }
    let mut rev = git(&dir, &["rev-parse", "--short", "HEAD"]).await.map(|b| String::from_utf8_lossy(&b).trim().to_string()).unwrap_or_default();
    if !rev.is_empty() && git(&dir, &["status", "--porcelain", "--", "."]).await.is_ok_and(|b| !b.is_empty()) { rev += " with uncommitted changes"; }
    let ins = a.db.lock().unwrap().c.execute("INSERT INTO builds VALUES(?1,?2,?3,'running',?4,NULL,?5,?6,'[]','')", params![id, cfg, name, now(), d.0.name, rev]);
    if let Err(e) = ins { a.building.lock().unwrap().remove(&id); return Err(e.into()); }
    a.db.lock().unwrap().audit(&d.0.id, "build.start", &name, "ok");
    let _ = a.event(None, "build", json!({ "id": id, "name": name, "state": "running", "by": d.0.name }));
    let (app, dev, bid) = (a.clone(), d.0.clone(), id.clone());
    tokio::spawn(async move {
        let (state, note, arts) = run_build(&app, &dev, &bid, &name, &dir, &command, &outputs, &rev, cancel).await;
        app.building.lock().unwrap().remove(&bid);
        let _ = app.db.lock().unwrap().c.execute("UPDATE builds SET state=?2,ended=?3,outputs=?4,note=?5 WHERE id=?1", params![bid, state, now(), json!(arts).to_string(), note]);
        let _ = app.event(None, "build", json!({ "id": bid, "name": name, "state": state, "note": note, "by": dev.name, "outputs": arts.len() }));
    });
    Ok(Json(json!({ "id": id })))
}
#[allow(clippy::too_many_arguments)]
async fn run_build(app: &App, dev: &Device, id: &str, name: &str, dir: &FsPath, command: &str, outputs: &str, rev: &str, cancel: std::sync::Arc<tokio::sync::Notify>) -> (&'static str, String, Vec<Value>) {
    let logs = app.data.join("logs");
    let _ = std::fs::create_dir_all(&logs);
    let Ok(mut log) = tokio::fs::File::create(logs.join(format!("{id}.log"))).await else { return ("failed", "The build log couldn't be created.".into(), vec![]) };
    let begun = SystemTime::now();
    let mut c = tokio::process::Command::new("cmd");
    #[cfg(windows)] { c.raw_arg(format!("/D /S /C \"{command} 2>&1\"")); c.creation_flags(0x0800_0000); }
    c.current_dir(dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let mut child = match c.spawn() { Ok(c) => c, Err(e) => return ("failed", s(e), vec![]) };
    let job = crate::store::job_for(&child); // dropping it ends the whole process tree, and nothing else
    let mut out = child.stdout.take().unwrap();
    let (mut buf, mut total) = (vec![0u8; 16 * 1024], 0usize);
    loop {
        tokio::select! {
            _ = cancel.notified() => { drop(job); let _ = child.kill().await; return ("cancelled", String::new(), vec![]); }
            n = out.read(&mut buf) => match n {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if total < 20 << 20 { let _ = log.write_all(&buf[..n]).await; }
                    total += n;
                    app.live("dev.build", None, json!({ "t": "buildlog", "id": id, "text": String::from_utf8_lossy(&buf[..n]) }));
                }
            }
        }
    }
    let _ = log.flush().await;
    let code = child.wait().await.ok().and_then(|s| s.code()).unwrap_or(-1);
    drop(job);
    if code != 0 { return ("failed", format!("The command ended with code {code}."), vec![]); }
    // Exit code zero isn't enough: only files written by this run count as its output.
    let Ok(real) = dir.canonicalize() else { return ("failed", "The project folder is unavailable.".into(), vec![]) };
    let mut found = vec![];
    for p in outputs.split(';') {
        let pat = format!("{}/{}", glob::Pattern::escape(&dir.to_string_lossy().replace('\\', "/")), p.trim());
        for f in glob::glob(&pat).into_iter().flatten().flatten() {
            let inside = f.canonicalize().is_ok_and(|x| x.starts_with(&real));
            if inside && f.is_file() && f.metadata().and_then(|m| m.modified()).is_ok_and(|m| m >= begun) && !found.contains(&f) { found.push(f); }
        }
    }
    if found.is_empty() { return ("no output", "The command succeeded but wrote no new matching file. Earlier results are unchanged.".into(), vec![]); }
    let mut arts = vec![];
    let note = if found.len() > 20 { format!("Kept the first 20 of {} files.", found.len()) } else { String::new() };
    for f in found.into_iter().take(20) {
        let store = app.data.join("artifacts");
        let nm = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match tokio::task::spawn_blocking(move || files::snapshot(&f, &store)).await {
            Ok(Ok((sha, size))) => match record(app, dev, nm, sha, size, if rev.is_empty() { format!("Build: {name}") } else { format!("Build: {name}, revision {rev}") }, None) { Ok(x) => arts.push(json!(x)), Err(_) => return ("failed", "An output couldn't be recorded.".into(), arts) },
            _ => return ("failed", format!("{nm} couldn't be captured."), arts),
        }
    }
    ("succeeded", note, arts)
}
pub async fn cancel_build(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("dev.build")?;
    match a.building.lock().unwrap().get(&id) { Some((_, c)) => c.notify_one(), None => return Err(missing("That build isn't running.")) }
    a.db.lock().unwrap().audit(&d.0.id, "build.cancel", &id, "ok");
    Ok(Json(json!({ "ok": true })))
}
fn log_path(a: &App, id: &str) -> Result<PathBuf, Fail> {
    if uuid::Uuid::parse_str(id).is_err() { return Err(missing("That build doesn't exist.")); }
    Ok(a.data.join("logs").join(format!("{id}.log")))
}
pub async fn build_log(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("dev.build")?;
    let b = tokio::fs::read(log_path(&a, &id)?).await.map_err(|_| missing("That log is no longer stored."))?;
    Ok(Json(json!({ "text": String::from_utf8_lossy(&b[b.len().saturating_sub(200_000)..]) })))
}
pub async fn save_log(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("dev.build")?; d.need("files.download")?;
    let (sha, size) = files::snapshot(&log_path(&a, &id)?, &a.data.join("artifacts"))?;
    Ok(Json(json!(record(&a, &d.0, format!("build-{}.log", &id[..8]), sha, size, "Build log".into(), None)?)))
}
