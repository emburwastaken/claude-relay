//! HTTP surface. Every handler authenticates the device and checks a capability on the host.
use crate::{desk, friends, store, work, App, Bus, GUEST_CAPS, PROTOCOL, Ticket, db::{Artifact, Device, Run, now}, files, secret, ws};
use axum::{Json, Router, body::Body, extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path, Query, State, WebSocketUpgrade},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts}, response::{IntoResponse, Response}, routing::{get, post}};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tower_http::{cors::CorsLayer, services::{ServeDir, ServeFile}};

pub struct Fail(pub StatusCode, pub String);
impl IntoResponse for Fail { fn into_response(self) -> Response { (self.0, Json(json!({ "error": self.1 }))).into_response() } }
impl From<String> for Fail { fn from(s: String) -> Self { Fail(StatusCode::BAD_REQUEST, s) } }
impl From<rusqlite::Error> for Fail { fn from(e: rusqlite::Error) -> Self { Fail(StatusCode::INTERNAL_SERVER_ERROR, format!("Storage error: {e}")) } }
pub type Res = Result<Json<Value>, Fail>;
pub fn denied() -> Fail { Fail(StatusCode::FORBIDDEN, "You don't have permission to do that.".into()) }
pub fn missing(s: &str) -> Fail { Fail(StatusCode::NOT_FOUND, s.into()) }

pub fn device(app: &App, token: &str) -> Option<Device> {
    app.db.lock().unwrap().device_by_token(&files::hash_bytes(token.as_bytes()))
}
pub struct Auth(pub Device);
impl FromRequestParts<App> for Auth {
    type Rejection = Fail;
    async fn from_request_parts(p: &mut Parts, app: &App) -> Result<Self, Fail> {
        p.headers.get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer "))
            .and_then(|t| device(app, t))
            .filter(|d| d.is_host() || !d.caps.iter().any(|c| c == friends::SHOW) || friends::ROUTES.contains(&p.uri.path())).map(Auth).ok_or(Fail(StatusCode::UNAUTHORIZED, "This device isn't paired with the host.".into()))
    }
}
impl Auth { pub fn need(&self, cap: &str) -> Result<&Device, Fail> { if self.0.can(cap) { Ok(&self.0) } else { Err(denied()) } } }

pub fn router(app: App, ui: &std::path::Path) -> Router {
    // Bearer tokens only, no cookies, so a cross-origin page has nothing ambient to abuse.
    let cors = CorsLayer::new().allow_origin(tower_http::cors::Any).allow_methods([Method::GET, Method::POST, Method::PUT])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE]);
    Router::new()
        .route("/api/health", get(health)).route("/api/pair", post(pair)).route("/api/me", get(me).post(set_me))
        .route("/api/invites", post(invite)).route("/api/devices", get(devices)).route("/api/devices/{id}", post(set_device))
        .route("/api/sessions", get(sessions)).route("/api/sessions/{id}/messages", get(messages)).route("/api/sessions/{id}/share", post(share))
        .route("/api/runs", get(runs)).route("/api/cmd", post(cmd))
        .route("/api/roots", get(roots).post(add_root)).route("/api/files", get(list)).route("/api/file", get(read).put(write))
        .route("/api/artifacts", get(artifacts)).route("/api/publish", post(publish)).route("/api/export", post(export))
        .route("/api/artifacts/{id}/ticket", post(ticket)).route("/dl/{ticket}", get(download))
        .route("/api/filedoc", post(work::open).get(work::state)).route("/api/filedoc/save", post(work::save))
        .route("/api/upload", post(work::upload)).route("/api/fileop", post(work::manage)).route("/api/archive", post(work::archive))
        .route("/api/git", get(work::git_status)).route("/api/git/diff", get(work::git_diff)).route("/api/git/commit", post(work::git_commit))
        .route("/api/builds", get(work::builds).post(work::add_config)).route("/api/builds/suggest", get(work::suggest))
        .route("/api/builds/{id}/remove", post(work::remove_config)).route("/api/builds/{id}/start", post(work::start_build))
        .route("/api/builds/{id}/cancel", post(work::cancel_build)).route("/api/builds/{id}/log", get(work::build_log).post(work::save_log))
        .route("/api/roots/{id}/remove", post(remove_root)).route("/api/find", get(find_path))
        .route("/api/organize/{id}", post(store::organize)).route("/api/runs/{id}/events", get(store::run_events)).route("/api/search", get(store::search))
        .route("/api/sessions/{id}/attachment", post(store::attachment)).route("/api/attach", post(store::attach))
        .route("/api/joined", get(store::joined).post(store::set_joined)).route("/api/settings", get(store::get_settings).post(store::set_settings))
        .route("/api/audit", get(store::audit)).route("/api/storage", get(store::storage)).route("/api/search/rebuild", post(store::rebuild_index))
        .route("/api/artifacts/{id}/remove", post(store::remove_artifact)).route("/api/backups", get(store::backups).post(store::backup_now))
        .route("/api/desk", get(desk::list)).route("/api/desk/setup", get(desk::setup)).route("/api/desk/decide", post(desk::decide)).route("/api/desk/stop", post(desk::stop)).route("/api/desk/send", post(desk::send))
        .route("/api/desk/poll", post(desk::poll)).route("/api/desk/do", post(desk::act)).route("/api/desk/ask", post(desk::ask))
        .route("/api/friends", get(friends::list)).route("/api/friends/push", post(friends::push)).route("/api/friends/pull", post(friends::pull)).route("/api/friends/hide", post(friends::hide))
        .route("/api/friends/ask", post(friends::ask)).route("/api/friends/chat/{id}", get(friends::read).post(friends::send)).route("/api/friends/chat/{id}/decide", post(friends::decide)).route("/api/friends/chat/{id}/stop", post(friends::stop)).route("/api/friends/give", post(friends::give)).route("/api/friends/do/{device}", post(friends::ask_for)).route("/api/friends/room", post(friends::room_friend)).route("/api/friends/room/{device}", post(friends::room_host)).route("/api/friends/past/{device}", get(friends::past))
        .route("/api/restore", post(store::restore)).route("/api/shell", post(store::shell))
        .route("/ws", get(|u: WebSocketUpgrade, ConnectInfo(from): ConnectInfo<SocketAddr>, State(a): State<App>| async move { u.max_message_size(4 * 1024 * 1024).on_upgrade(move |s| ws::run(a, s, !from.ip().is_loopback())) }))
        .fallback_service(ServeDir::new(ui).fallback(ServeFile::new(ui.join("index.html"))))
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024)).layer(cors).layer(axum::middleware::from_fn_with_state(app.clone(), gate)).with_state(app)
}
/// While sharing is off, only this PC is answered, even on a connection that was already open.
async fn gate(State(a): State<App>, ConnectInfo(from): ConnectInfo<SocketAddr>, r: axum::extract::Request, next: axum::middleware::Next) -> Response {
    if !from.ip().is_loopback() && !a.has_network() { return Fail(StatusCode::SERVICE_UNAVAILABLE, "This PC isn't sharing right now.".into()).into_response(); }
    next.run(r).await
}

async fn health(State(a): State<App>) -> Json<Value> {
    Json(json!({ "app": "claude-relay", "protocol": PROTOCOL, "version": env!("CARGO_PKG_VERSION"), "hostId": a.db.lock().unwrap().meta("host_id") }))
}
async fn me(State(a): State<App>, d: Auth) -> Json<Value> {
    Json(json!({ "device": d.0, "hostId": a.db.lock().unwrap().meta("host_id"),
        "host": a.db.lock().unwrap().c.query_row("SELECT name FROM devices WHERE role='host'", [], |r| r.get::<_, String>(0)).ok().filter(|_| d.0.active()), "addrs": if d.0.is_host() { json!(*a.addrs.lock().unwrap()) } else { json!([]) } }))
}
fn clean_name(s: &str) -> String { s.chars().filter(|c| !c.is_control()).take(40).collect::<String>().trim().to_string() }
fn clean_color(s: &str) -> Option<String> { (s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())).then(|| s.to_string()) }

#[derive(Deserialize)] struct Profile { name: String, color: String }
async fn set_me(State(a): State<App>, d: Auth, Json(p): Json<Profile>) -> Res {
    let (name, color) = (clean_name(&p.name), clean_color(&p.color).ok_or("Choose a valid colour.".to_string())?);
    if name.is_empty() { return Err("Enter a name.".to_string().into()); }
    a.db.lock().unwrap().c.execute("UPDATE devices SET name=?2,color=?3 WHERE id=?1", params![d.0.id, name, color])?;
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}

// --- pairing ---------------------------------------------------------------------------------
async fn invite(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let code = secret()[..20].to_string(); // 80 bits, single use, ten minutes
    let expires = now() + 3_600_000;
    let db = a.db.lock().unwrap();
    db.c.execute("INSERT INTO invites(hash,expires) VALUES(?1,?2)", params![files::hash_bytes(code.as_bytes()), expires])?;
    db.audit(&d.0.id, "invite.create", "", "ok");
    Ok(Json(json!({ "code": code, "expires": expires })))
}
#[derive(Deserialize)] struct PairReq { code: String, name: String, color: String, #[serde(default)] shows: bool }
async fn pair(State(a): State<App>, Json(p): Json<PairReq>) -> Res {
    {
        let mut t = a.pair_tries.lock().unwrap();
        while t.front().is_some_and(|x| *x < now() - 60_000) { t.pop_front(); }
        if t.len() >= 10 { return Err(Fail(StatusCode::TOO_MANY_REQUESTS, "Too many attempts. Wait a minute and try again.".into())); }
        t.push_back(now());
    }
    let name = clean_name(&p.name);
    if name.is_empty() { return Err("Enter a name.".to_string().into()); }
    let color = clean_color(&p.color).ok_or("Choose a valid colour.".to_string())?;
    let token = secret();
    let n = u32::from_str_radix(&secret()[..8], 16).unwrap_or(0) % 1_000_000;
    let dev = Device { id: uuid::Uuid::new_v4().to_string(), name, color, role: "guest".into(), status: "pending".into(),
        caps: if p.shows { vec![friends::SHOW.into()] } else { vec![] }, verify: format!("{n:06}"), created: now() };
    {
        let db = a.db.lock().unwrap();
        let used = db.c.execute("UPDATE invites SET used=1 WHERE hash=?1 AND used=0 AND expires>?2",
            params![files::hash_bytes(p.code.trim().as_bytes()), now()])?;
        if used != 1 { return Err(Fail(StatusCode::FORBIDDEN, "That invitation is invalid, expired or already used. Ask the host for a new one.".into())); }
        db.add_device(&dev, &files::hash_bytes(token.as_bytes()))?;
        db.audit(&dev.id, "pair.request", &dev.name, "pending");
    }
    let _ = a.event(None, "pair_request", json!({ "device": dev.id }));
    Ok(Json(json!({ "token": token, "device": dev })))
}
async fn devices(State(a): State<App>, d: Auth) -> Res { d.need("admin")?; Ok(Json(json!(a.db.lock().unwrap().devices()?))) }
#[derive(Deserialize)] struct SetDevice { action: String, caps: Option<Vec<String>> }
async fn set_device(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(b): Json<SetDevice>) -> Res {
    d.need("admin")?;
    let caps: Vec<String> = b.caps.unwrap_or_else(|| GUEST_CAPS.iter().map(|s| s.to_string()).collect())
        .into_iter().filter(|c| GUEST_CAPS.contains(&c.as_str())).collect();
    let n = {
        let db = a.db.lock().unwrap();
        let cur = db.device(&id).ok_or_else(|| missing("That device doesn't exist."))?;
        // Someone who came to show their chats never gets access to this PC, whatever was ticked.
        let caps = if cur.caps.iter().any(|c| c == friends::SHOW) { vec![friends::SHOW.to_string()] } else { caps };
        let n = match b.action.as_str() {
            "approve" if cur.status != "revoked" => db.set_device(&id, "active", &caps)?,
            "approve" => return Err("A revoked device needs a new invitation.".to_string().into()),
            "revoke" => db.set_device(&id, "revoked", &[])?,
            _ => return Err("Unknown action.".to_string().into()),
        };
        db.audit(&d.0.id, &format!("device.{}", b.action), &id, "ok");
        n
    };
    if b.action == "revoke" { a.tickets.lock().unwrap().retain(|_, t| t.device != id); a.friends.lock().unwrap().retain(|k, _| k.0 != id); friends::forget(&a, &id); }
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "changed": n })))
}

// --- chats -----------------------------------------------------------------------------------
pub async fn catalog(a: &App) -> Result<Vec<Value>, String> {
    let mut g = a.sessions.lock().await; // held across the call so concurrent readers share one refresh
    if now() - g.0 > 4000 {
        let v = a.worker.call("list", json!({})).await?;
        *g = (now(), v.as_array().cloned().unwrap_or_default());
    }
    Ok(g.1.clone())
}
#[derive(Deserialize)] struct Search { #[serde(default)] q: String }
async fn sessions(State(a): State<App>, d: Auth, Query(s): Query<Search>) -> Res {
    d.need("chats.read")?;
    let all = catalog(&a).await?;
    let q = s.q.to_lowercase();
    let org = store::organized(&a);
    let db = a.db.lock().unwrap();
    let list: Vec<Value> = all.into_iter().filter_map(|mut v| {
        let hidden = db.excluded(v["sessionId"].as_str().unwrap_or(""));
        if hidden && !d.0.is_host() { return None; }
        if let Some((pin, arch, title)) = v["sessionId"].as_str().and_then(|i| org.get(i)) {
            v["pinned"] = json!(pin); v["archived"] = json!(arch);
            if let Some(t) = title { v["customTitle"] = json!(t); }
        }
        if !q.is_empty() && !["summary", "customTitle", "firstPrompt", "cwd"].iter().any(|k| v[k].as_str().is_some_and(|x| x.to_lowercase().contains(&q))) { return None; }
        v["excluded"] = json!(hidden);
        Some(v)
    }).collect();
    Ok(Json(json!({ "sessions": list, "coverage": "Local Claude Code and Desktop Code chats on the host. Cloud, SSH and WSL chats aren't included.", "asOf": now() })))
}
#[derive(Deserialize)] struct Page { before: Option<u32>, limit: Option<u32>, around: Option<String> }
pub fn chat_access(a: &App, d: &Auth, id: &str) -> Result<(), Fail> {
    d.need("chats.read")?;
    if uuid::Uuid::parse_str(id).is_err() { return Err(missing("That chat doesn't exist.")); }
    if !d.0.is_host() && a.db.lock().unwrap().excluded(id) { return Err(missing("That chat doesn't exist.")); }
    Ok(())
}
async fn messages(State(a): State<App>, d: Auth, Path(id): Path<String>, Query(p): Query<Page>) -> Res {
    chat_access(&a, &d, &id)?;
    let limit = p.limit.unwrap_or(100).min(500);
    Ok(Json(a.worker.call("page", json!({ "sessionId": id, "before": p.before, "limit": limit, "around": p.around })).await?))
}
#[derive(Deserialize)] struct Share { shared: bool }
async fn share(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(s): Json<Share>) -> Res {
    d.need("admin")?;
    {
        let db = a.db.lock().unwrap();
        if s.shared { db.c.execute("DELETE FROM excluded WHERE session=?1", [&id])?; } else { db.c.execute("INSERT OR IGNORE INTO excluded VALUES(?1)", [&id])?; }
        db.audit(&d.0.id, if s.shared { "chat.share" } else { "chat.exclude" }, &id, "ok");
    }
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}
async fn runs(State(a): State<App>, d: Auth) -> Res {
    d.need("chats.read")?;
    let all = a.db.lock().unwrap().runs()?;
    let org = store::organized(&a);
    Ok(Json(json!(all.into_iter().filter(|r| a.run_visible(&d.0, &r.id)).map(|mut r| {
        let (pin, arch, title) = org.get(&r.id).cloned().unwrap_or_default();
        if let Some(t) = title { r.title = t; }
        let mut v = json!(r);
        v["pinned"] = json!(pin); v["archived"] = json!(arch);
        v
    }).collect::<Vec<_>>())))
}

// --- commands --------------------------------------------------------------------------------
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
struct Cmd { id: String, #[serde(rename = "type")] kind: String, #[serde(default)] run_id: String, #[serde(default)] args: Value }

async fn cmd(State(a): State<App>, d: Auth, Json(c): Json<Cmd>) -> Res {
    if c.id.is_empty() || c.id.len() > 64 { return Err("Missing operation id.".to_string().into()); }
    let cap = match c.kind.as_str() {
        "start" | "send" | "close" => "agent.submit",
        "decide" => "agent.approve", "stop" => "agent.stop", "say" => "discuss",
        _ => return Err("Unknown command.".to_string().into()),
    };
    d.need(cap)?;
    if !c.run_id.is_empty() && !a.run_visible(&d.0, &c.run_id) { return Err(missing("That session doesn't exist.")); }
    {
        let db = a.db.lock().unwrap();
        let fresh = db.c.execute("INSERT OR IGNORE INTO receipts VALUES(?1,?2,'dispatched','null',?3)", params![d.0.id, c.id, now()])?;
        if fresh == 0 {
            let (state, result): (String, String) = db.c.query_row("SELECT state,result FROM receipts WHERE device=?1 AND cmd=?2", params![d.0.id, c.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            return Ok(Json(json!({ "duplicate": true, "state": state, "result": serde_json::from_str::<Value>(&result).unwrap_or(Value::Null) })));
        }
    }
    let out = execute(&a, &d.0, &c).await;
    let (state, result) = match &out { Ok(v) => ("completed", v.clone()), Err(e) => ("failed", json!(e)) };
    let db = a.db.lock().unwrap();
    db.c.execute("UPDATE receipts SET state=?3,result=?4 WHERE device=?1 AND cmd=?2", params![d.0.id, c.id, state, result.to_string()])?;
    if cap != "discuss" { db.audit(&d.0.id, &format!("cmd.{}", c.kind), &c.run_id, state); }
    out.map(|v| Json(json!({ "state": "completed", "result": v }))).map_err(|e| Fail(StatusCode::CONFLICT, e))
}

/// The submitted text is taken from the shared draft on the host, or given directly.
fn submission(a: &App, d: &Device, args: &Value) -> Result<(String, Vec<String>, Vec<Value>), String> {
    if let Some(doc) = args["draft"].as_str() {
        let (t, mut who, att) = a.take_draft(doc, false)?;
        if !who.contains(&d.name) { who.push(d.name.clone()); }
        // Attachments are named by id. The host looks up the bytes itself.
        let rows = a.db.lock().unwrap().artifact_rows().map_err(|e| e.to_string())?;
        let files = att.iter().take(20).filter_map(|id| rows.iter().find(|r| &r.id == id && r.session.is_none())).map(|r| json!({ "id": r.id, "name": r.name, "size": r.size, "sha256": r.sha256 })).collect();
        return Ok((t, who, files));
    }
    let t = args["text"].as_str().unwrap_or("").trim().to_string();
    if t.is_empty() || t.len() > 400_000 { return Err("Write a message first.".into()); }
    Ok((t, vec![d.name.clone()], vec![]))
}
/// Images, PDFs and text go to Claude directly. Anything else, or anything large, is handed over as a file it can open.
fn blobs(a: &App, f: &[Value], text: &mut String) -> Vec<Value> {
    let mut out = vec![];
    for x in f {
        let (Some(sha), Some(id), name) = (x["sha256"].as_str(), x["id"].as_str(), x["name"].as_str().unwrap_or("file")) else { continue };
        let p = a.data.join("artifacts").join(sha);
        let small = std::fs::metadata(&p).is_ok_and(|m| m.len() <= 20 << 20);
        match small.then(|| std::fs::read(&p).ok()).flatten().and_then(|b| store::kind(&b)) {
            Some(t) => out.push(json!({ "path": p, "name": name, "type": t })),
            None => if let Some(to) = store::for_claude(a, id, sha, name) { text.push_str(&format!("\n\nAttached file: {}", to.display())); }
        }
    }
    out
}

async fn execute(a: &App, d: &Device, c: &Cmd) -> Result<Value, String> {
    let s = |e: rusqlite::Error| e.to_string();
    match c.kind.as_str() {
        "start" => {
            let root = c.args["root"].as_str().unwrap_or("");
            let resume = c.args["resume"].as_str();
            let cwd = match resume {
                Some(sid) => a.worker.call("info", json!({ "sessionId": sid })).await?["cwd"].as_str().map(str::to_string)
                    .ok_or("That chat's folder isn't recorded, so it can't be continued.")?,
                None => root_path(a, root)?.to_string_lossy().into_owned(),
            };
            if !std::path::Path::new(&cwd).is_dir() { return Err("The project folder isn't available.".into()); }
            let max = store::settings(a)["maxRuns"].as_u64().unwrap_or(3) as usize;
            let active = a.db.lock().unwrap().runs().map_err(s)?.iter().filter(|r| ["starting", "running", "waiting", "idle"].contains(&r.state.as_str())).count();
            if active >= max { return Err(format!("{max} chats are already open in Relay. End one first, or raise the limit in Settings.")); }
            let (mut text, authors, att) = submission(a, d, &c.args)?;
            // Continue a copy: the original transcript keeps its single writer (Desktop or the CLI).
            let forked = match resume {
                Some(sid) => Some(a.worker.call("fork", json!({ "sessionId": sid })).await?["sessionId"].as_str().ok_or("The chat couldn't be copied.")?.to_string()),
                None => None,
            };
            let id = uuid::Uuid::new_v4().to_string();
            let first = text.lines().next().unwrap_or("").trim();
            let mut title: String = first.chars().take(60).collect();
            if first.chars().count() > 60 { title = title.trim_end().to_string() + "…"; }
            let run = Run { id: id.clone(), session_id: forked.clone(), cwd: cwd.clone(), title, state: "starting".into(),
                origin: if resume.is_some() { "copy" } else { "new" }.into(), created: now() };
            a.db.lock().unwrap().c.execute("INSERT INTO runs VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![run.id, run.session_id, run.cwd, run.title, run.state, run.origin, run.created]).map_err(s)?;
            a.event(Some(&id), "run_created", json!(run))?;
            a.event(Some(&id), "prompt", json!({ "text": text, "authors": authors, "files": att }))?;
            let files = blobs(a, &att, &mut text);
            let r = a.worker.call("start", json!({ "runId": id, "cwd": cwd, "prompt": text, "files": files, "model": c.args["model"], "resume": forked, "loadSettings": c.args["loadSettings"] == true })).await;
            if let Err(e) = r { a.set_run(&id, "error", None); return Err(e); }
            Ok(json!({ "runId": id }))
        }
        "send" => {
            let run = a.db.lock().unwrap().run(&c.run_id).ok_or("That session doesn't exist.")?;
            if !["idle", "running", "waiting"].contains(&run.state.as_str()) { return Err("That session isn't active. Continue it as a copy.".into()); }
            let (mut text, authors, att) = submission(a, d, &c.args)?;
            a.event(Some(&c.run_id), "prompt", json!({ "text": text, "authors": authors, "files": att }))?;
            let files = blobs(a, &att, &mut text);
            a.worker.call("send", json!({ "runId": c.run_id, "text": text, "files": files })).await?;
            if run.state == "idle" { a.set_run(&c.run_id, "running", None); }
            Ok(Value::Null)
        }
        "decide" => {
            let rid = c.args["requestId"].as_str().unwrap_or("");
            let allow = c.args["behavior"] == "allow";
            {
                let mut g = a.asks.lock().unwrap();
                let ask = g.get(rid).filter(|x| x.run == c.run_id).ok_or("That request was already resolved.")?;
                if ask.question && allow && !d.can("agent.submit") { return Err("Only the host can answer Claude's questions.".into()); }
                g.remove(rid); // first valid decision wins
            }
            let mut args = json!({ "runId": c.run_id, "requestId": rid, "behavior": if allow { "allow" } else { "deny" } });
            if d.can("agent.submit") { args["answers"] = c.args["answers"].clone(); args["message"] = c.args["message"].clone(); }
            a.event(Some(&c.run_id), "decision", json!({ "requestId": rid, "allowed": allow, "by": d.name, "answers": args["answers"] }))?;
            a.worker.call("decide", args).await?;
            a.set_run(&c.run_id, "running", None);
            Ok(Value::Null)
        }
        "stop" => {
            a.event(Some(&c.run_id), "stop_requested", json!({ "by": d.name }))?;
            a.worker.call("interrupt", json!({ "runId": c.run_id })).await
        }
        "close" => a.worker.call("close", json!({ "runId": c.run_id })).await,
        "say" => {
            let t = c.args["text"].as_str().unwrap_or("").trim();
            // A shared file is named by id and must be one this person can already download.
            let file = match c.args["file"].as_str() {
                Some(id) => {
                    let f = a.db.lock().unwrap().artifact_rows().map_err(s)?.into_iter().find(|r| r.id == id).ok_or("That file doesn't exist.")?;
                    if !artifact_visible(a, d, &f) { return Err("That file doesn't exist.".into()); }
                    json!({ "id": f.id, "name": f.name, "size": f.size })
                }
                None => Value::Null,
            };
            if (t.is_empty() && file.is_null()) || t.len() > 8000 { return Err("Messages can be up to 8,000 characters.".into()); }
            Ok(json!(a.event(None, "discussion", json!({ "text": t, "file": file, "by": d.name, "color": d.color, "device": d.id }))?))
        }
        _ => Err("Unknown command.".into()),
    }
}

// --- files -----------------------------------------------------------------------------------
pub fn root_path(a: &App, id: &str) -> Result<PathBuf, String> {
    a.db.lock().unwrap().c.query_row("SELECT path FROM roots WHERE id=?1", [id], |r| r.get::<_, String>(0)).map(PathBuf::from)
        .map_err(|_| "That folder isn't shared.".into())
}
async fn roots(State(a): State<App>, d: Auth) -> Res {
    d.need("files.read")?;
    let db = a.db.lock().unwrap();
    let host = d.0.is_host();
    let v: Vec<Value> = db.c.prepare("SELECT id,name,path FROM roots ORDER BY name")?.query_map([], |r| {
        Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "path": if host { Some(r.get::<_, String>(2)?) } else { None } }))
    })?.collect::<Result<_, _>>()?;
    Ok(Json(json!(v)))
}
#[derive(Deserialize)] struct AddRoot { path: String }
async fn add_root(State(a): State<App>, d: Auth, Json(b): Json<AddRoot>) -> Res {
    d.need("admin")?;
    let p = PathBuf::from(b.path.trim().trim_matches('"'));
    if !p.is_absolute() || !p.is_dir() { return Err("Enter the full path of an existing folder.".to_string().into()); }
    if p.parent().is_none() { return Err("Choose a project folder, not a whole drive.".to_string().into()); }
    let id = uuid::Uuid::new_v4().to_string();
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    {
        let db = a.db.lock().unwrap();
        if db.c.execute("INSERT OR IGNORE INTO roots VALUES(?1,?2,?3)", params![id, name, p.to_string_lossy()])? == 0 { return Err("That folder is already shared.".to_string().into()); }
        db.audit(&d.0.id, "root.add", &name, "ok");
    }
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "id": id, "name": name })))
}
#[derive(Deserialize)] pub struct Loc { pub root: String, #[serde(default)] pub path: String }
pub fn locate(a: &App, d: &Device, root: &str, path: &str, writing: bool) -> Result<PathBuf, Fail> {
    let base = root_path(a, root)?;
    let p = files::resolve(&base, path)?;
    if !d.is_host() {
        if files::is_secret(&base, &p) { return Err(missing("That file isn't shared.")); }
        if writing && files::is_protected(&base, &p) { return Err(Fail(StatusCode::FORBIDDEN, "Only the host can change files that configure Claude or Git.".into())); }
    }
    Ok(p)
}
async fn remove_root(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("admin")?;
    let db = a.db.lock().unwrap();
    db.c.execute("DELETE FROM roots WHERE id=?1", [&id])?; // stops sharing only; the folder itself is untouched
    db.c.execute("DELETE FROM build_cfg WHERE root=?1", [&id])?;
    db.audit(&d.0.id, "root.remove", &id, "ok");
    let _ = a.bus.send(Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] struct Abs { path: String }
/// Turn a path mentioned in a chat into a shared file, when it is one.
async fn find_path(State(a): State<App>, d: Auth, Query(q): Query<Abs>) -> Res {
    d.need("files.read")?;
    let gone = || missing("That file isn't in a shared folder, or no longer exists.");
    let real = PathBuf::from(&q.path).canonicalize().map_err(|_| gone())?;
    let ids: Vec<String> = a.db.lock().unwrap().c.prepare("SELECT id FROM roots")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    for id in ids {
        let Ok(base) = root_path(&a, &id).and_then(|p| p.canonicalize().map_err(|e| e.to_string())) else { continue };
        let Ok(rel) = real.strip_prefix(&base) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if real.is_file() && locate(&a, &d.0, &id, &rel, false).is_ok() { return Ok(Json(json!({ "root": id, "path": rel }))); }
    }
    Err(gone())
}
async fn list(State(a): State<App>, d: Auth, Query(l): Query<Loc>) -> Res {
    d.need("files.read")?;
    let base = root_path(&a, &l.root)?;
    let dir = locate(&a, &d.0, &l.root, &l.path, false)?;
    let mut v = vec![];
    let mut truncated = false;
    for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        if v.len() >= 5000 { truncated = true; break; }
        if !d.0.is_host() && files::is_secret(&base, &base.canonicalize().unwrap_or_default().join(e.file_name())) { continue; }
        let Ok(m) = e.metadata() else { continue };
        if e.file_name().to_string_lossy().starts_with(".relay-") { continue; }
        v.push(json!({ "name": e.file_name().to_string_lossy(), "dir": m.is_dir(), "size": m.len() }));
    }
    v.sort_by_key(|x| (x["dir"] != true, x["name"].as_str().unwrap_or("").to_lowercase()));
    Ok(Json(json!({ "entries": v, "truncated": truncated })))
}
async fn read(State(a): State<App>, d: Auth, Query(l): Query<Loc>) -> Res {
    d.need("files.read")?;
    let p = locate(&a, &d.0, &l.root, &l.path, false)?;
    let m = std::fs::metadata(&p).map_err(|_| missing("That file doesn't exist."))?;
    if !m.is_file() { return Err("That isn't a file.".to_string().into()); }
    if m.len() > files::MAX_TEXT { return Ok(Json(json!({ "tooLarge": true, "size": m.len() }))); }
    let b = std::fs::read(&p).map_err(|e| e.to_string())?;
    let hash = files::hash_bytes(&b);
    match String::from_utf8(b) {
        Ok(t) if !t.contains('\0') => Ok(Json(json!({ "text": t, "hash": hash }))),
        _ => Ok(Json(json!({ "binary": true, "size": m.len() }))),
    }
}
/// Serialises the check-then-replace step of every save.
pub static SAVES: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[derive(Deserialize)] struct WriteReq { root: String, path: String, text: String, base: Option<String> }
async fn write(State(a): State<App>, d: Auth, Json(w): Json<WriteReq>) -> Result<Response, Fail> {
    d.need("files.write")?;
    if w.path.is_empty() { return Err("Name the file.".to_string().into()); }
    let p = locate(&a, &d.0, &w.root, &w.path, true)?;
    let r = { let _g = SAVES.lock().unwrap(); files::save(&p, w.text.as_bytes(), w.base.as_deref())? };
    a.db.lock().unwrap().audit(&d.0.id, "file.write", &w.path, if matches!(r, files::Save::Ok(_)) { "ok" } else { "conflict" });
    Ok(match r {
        files::Save::Ok(h) => Json(json!({ "hash": h })).into_response(),
        files::Save::Conflict(cur) => (StatusCode::CONFLICT, Json(json!({ "error": "This file changed on disk since you opened it. Your edits are still here.", "current": cur }))).into_response(),
    })
}

// --- downloads -------------------------------------------------------------------------------
pub fn record(a: &App, d: &Device, name: String, sha: String, size: u64, source: String, session: Option<String>) -> Result<Artifact, Fail> {
    let art = Artifact { id: uuid::Uuid::new_v4().to_string(), name, size, sha256: sha, source, creator: d.name.clone(), created: now(), session };
    a.db.lock().unwrap().c.execute("INSERT INTO artifacts VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![art.id, art.name, art.size as i64, art.sha256, art.source, art.creator, art.created, art.session])?;
    if art.session.is_none() { a.event(None, "artifact", json!(art))?; }
    Ok(art)
}
/// Marks a copy of a file guests aren't allowed to see.
const PRIVATE: &str = "private";
fn artifact_visible(a: &App, d: &Device, x: &Artifact) -> bool {
    d.is_host() || x.session.as_ref().is_none_or(|s| s != PRIVATE && d.can("chats.read") && !a.db.lock().unwrap().excluded(s))
}
async fn artifacts(State(a): State<App>, d: Auth) -> Res {
    d.need("files.download")?;
    let all = a.db.lock().unwrap().artifact_rows()?;
    Ok(Json(json!(all.into_iter().filter(|x| artifact_visible(&a, &d.0, x)).collect::<Vec<_>>())))
}
async fn publish(State(a): State<App>, d: Auth, Json(l): Json<Loc>) -> Res {
    d.need("files.download")?; d.need("files.read")?;
    let p = locate(&a, &d.0, &l.root, &l.path, false)?;
    let private = files::is_secret(&root_path(&a, &l.root)?, &p).then(|| PRIVATE.to_string());
    store::need_space(&a.data)?;
    let store = a.data.join("artifacts");
    let (sha, size) = tokio::task::spawn_blocking(move || files::snapshot(&p, &store)).await.map_err(|e| e.to_string())??;
    let name = l.path.rsplit(['/', '\\']).next().unwrap_or("file").to_string();
    Ok(Json(json!(record(&a, &d.0, name, sha, size, l.path, private)?)))
}
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct Export { session_id: String, format: String }
async fn export(State(a): State<App>, d: Auth, Json(x): Json<Export>) -> Res {
    d.need("files.download")?; chat_access(&a, &d, &x.session_id)?;
    let mut all = vec![];
    loop {
        let v = a.worker.call("history", json!({ "sessionId": x.session_id, "offset": all.len(), "limit": 500 })).await?;
        let page = v.as_array().cloned().unwrap_or_default();
        let n = page.len();
        all.extend(page);
        if n < 500 { break; }
    }
    let (body, ext) = if x.format == "json" {
        (serde_json::to_string_pretty(&json!({ "sessionId": x.session_id, "exportedAt": now(), "messages": all })).unwrap(), "json")
    } else { (markdown(&all), "md") };
    let tmp = a.data.join(format!("export-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    let r = files::snapshot(&tmp, &a.data.join("artifacts"));
    let _ = std::fs::remove_file(&tmp);
    let (sha, size) = r?;
    Ok(Json(json!(record(&a, &d.0, format!("chat-{}.{ext}", &x.session_id[..8]), sha, size, "Chat export".into(), Some(x.session_id))?)))
}
fn markdown(all: &[Value]) -> String {
    let mut s = String::from("# Chat export\n");
    for m in all {
        let who = match m["type"].as_str() { Some("user") => "You", Some("assistant") => "Claude", _ => continue };
        let mut body = String::new();
        if let Some(t) = m["content"].as_str() { body.push_str(t); }
        for b in m["content"].as_array().into_iter().flatten() {
            match b["type"].as_str() {
                Some("text") => { body.push_str(b["text"].as_str().unwrap_or("")); body.push_str("\n\n"); }
                Some("tool_use") => body.push_str(&format!("*Used {}*\n\n", b["name"].as_str().unwrap_or("a tool"))),
                Some("image" | "document") => body.push_str("*(attachment, not included)*\n\n"),
                _ => {}
            }
        }
        if !body.trim().is_empty() { s.push_str(&format!("\n## {who}\n\n{}\n", body.trim())); }
    }
    s
}
async fn ticket(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("files.download")?;
    let art = a.db.lock().unwrap().artifact_rows()?.into_iter().find(|x| x.id == id).ok_or_else(|| missing("That download doesn't exist."))?;
    if !artifact_visible(&a, &d.0, &art) { return Err(missing("That download doesn't exist.")); }
    let t = secret();
    let mut g = a.tickets.lock().unwrap();
    g.retain(|_, t| t.expires > now());
    g.insert(files::hash_bytes(t.as_bytes()), Ticket { artifact: id, device: d.0.id.clone(), expires: now() + 1_800_000 });
    Ok(Json(json!({ "url": format!("/dl/{t}"), "sha256": art.sha256, "size": art.size, "name": art.name })))
}
async fn download(State(a): State<App>, Path(t): Path<String>, h: HeaderMap) -> Result<Response, Fail> {
    let gone = || Fail(StatusCode::GONE, "This download link has expired. Start the download again.".into());
    let (aid, did) = {
        let g = a.tickets.lock().unwrap();
        let t = g.get(&files::hash_bytes(t.as_bytes())).filter(|t| t.expires > now()).ok_or_else(gone)?;
        (t.artifact.clone(), t.device.clone())
    };
    let (dev, art) = {
        let db = a.db.lock().unwrap();
        (db.device(&did).filter(|d| d.can("files.download")).ok_or_else(gone)?, db.artifact_rows()?.into_iter().find(|x| x.id == aid).ok_or_else(gone)?)
    };
    if !artifact_visible(&a, &dev, &art) { return Err(gone()); }
    let mut f = tokio::fs::File::open(a.data.join("artifacts").join(&art.sha256)).await.map_err(|_| missing("This file is no longer stored on the host."))?;
    let etag = format!("\"{}\"", art.sha256);
    // Only honour a resume when the client's partial bytes came from this exact content.
    let same = h.get(header::IF_RANGE).is_none_or(|v| v.as_bytes() == etag.as_bytes());
    let range = h.get(header::RANGE).and_then(|v| v.to_str().ok()).filter(|_| same).and_then(|r| r.strip_prefix("bytes=")).filter(|r| !r.contains(','));
    let (mut start, mut end, mut status) = (0, art.size.saturating_sub(1), StatusCode::OK);
    if let Some((s, e)) = range.and_then(|r| r.split_once('-')) {
        let parsed = match (s.parse::<u64>(), e.parse::<u64>()) {
            (Ok(s), Ok(e)) => Some((s, e.min(end))), (Ok(s), Err(_)) if e.is_empty() => Some((s, end)),
            (Err(_), Ok(n)) if s.is_empty() && n > 0 => Some((art.size.saturating_sub(n), end)), _ => None,
        };
        match parsed {
            Some((s, e)) if s <= e && s < art.size => { start = s; end = e; status = StatusCode::PARTIAL_CONTENT; }
            _ => return Ok((StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{}", art.size))]).into_response()),
        }
    }
    let len = if art.size == 0 { 0 } else { end - start + 1 };
    f.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| e.to_string())?;
    let mut r = Response::builder().status(status).header(header::CONTENT_TYPE, "application/octet-stream").header(header::CONTENT_LENGTH, len)
        .header(header::ACCEPT_RANGES, "bytes").header(header::ETAG, etag).header("X-Content-Type-Options", "nosniff").header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(Body::from_stream(tokio_util::io::ReaderStream::with_capacity(f.take(len), 64 * 1024))).map_err(|e| e.to_string())?;
    if status == StatusCode::PARTIAL_CONTENT { r.headers_mut().insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {start}-{end}/{}", art.size)).unwrap()); }
    let enc: String = art.name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    r.headers_mut().insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("attachment; filename*=UTF-8''{enc}")).unwrap());
    Ok(r)
}
