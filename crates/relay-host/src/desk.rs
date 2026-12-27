//! Relay inside the Claude app. A small mod in Claude Code's own mod system talks to these routes.
//! Its key is separate from the host credential, changes at every start, works only on this PC, and opens nothing but these routes.
use crate::{App, api::{Auth, Fail, Res, chat_access, denied, missing}, b64, db::now, secret, store};
use axum::{Json, extract::{ConnectInfo, FromRequestParts, State}, http::request::Parts};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, net::SocketAddr, path::{Path, PathBuf}, time::Duration};
use yrs::{Array, GetString, Text, Transact};

const FILES: &[(&str, &str)] = &[
    (".claude-plugin/plugin.json", include_str!("../../../packages/claude-app-mod/.claude-plugin/plugin.json")),
    ("hooks/hooks.json", include_str!("../../../packages/claude-app-mod/hooks/hooks.json")),
    ("hooks/register.tsx", include_str!("../../../packages/claude-app-mod/hooks/register.tsx")),
    ("hooks/pointer.tsx", include_str!("../../../packages/claude-app-mod/hooks/pointer.tsx")),
    ("types/index.d.ts", include_str!("../../../packages/claude-app-mod/types/index.d.ts")),
];
const NAME: &str = "relay-link";
const GONE: i64 = 45_000; // a chat that hasn't checked in for this long is closed

/// Where the mod finds Relay, and the folder Claude Code loads personal mods from.
#[derive(Clone)] pub struct Link { pub file: PathBuf, pub skills: PathBuf }
#[derive(Clone)] pub struct Ask { id: String, tool: String, input: Value, at: i64, polled: i64, done: Option<(bool, String, Value)> }
#[derive(Default)] pub struct Chat { sends: bool, out: Vec<(String, String, String)>, title: String, state: String, approvals: bool, seen: i64, version: String, stop: Option<String>, asks: Vec<Ask> }
#[derive(Default)] pub struct Desk { pub key: String, pub chats: HashMap<String, Chat>, pub people: HashMap<String, Value>, pub update: String }

/// Install or remove the mod to match the setting. Only files Relay wrote are ever removed.
pub fn sync(a: &App) -> Result<(), String> {
    let Some(l) = &a.link else { return Ok(()) };
    let dir = l.skills.join(NAME);
    let ours = std::fs::read_to_string(dir.join(FILES[0].0)).is_ok_and(|t| t.contains("Relay inside the Claude app"));
    if store::settings(a)["claudeApp"] == true {
        if dir.exists() && !ours { return Err(format!("{} already exists and isn't Relay's, so it was left alone.", dir.display())); }
        for (name, text) in FILES {
            let p = dir.join(name);
            if std::fs::read_to_string(&p).is_ok_and(|t| t == *text) { continue; } // an unchanged file keeps open chats from reloading
            put(&p, text)?;
        }
        let addr = a.addrs.lock().unwrap().iter().copied().find(|x| x.ip().is_loopback()).ok_or("Relay isn't listening on this PC.")?;
        put(&l.file, &json!({ "url": format!("http://{addr}"), "key": a.desk.lock().unwrap().key, "app": std::env::current_exe().ok() }).to_string())
    } else {
        let _ = std::fs::remove_file(&l.file);
        a.desk.lock().unwrap().chats.clear();
        if ours {
            for (name, _) in FILES { let _ = std::fs::remove_file(dir.join(name)); }
            for d in [".claude-plugin", "hooks", "types", ""] { let _ = std::fs::remove_dir(dir.join(d)); } // only if empty
        }
        Ok(())
    }
}
fn put(p: &Path, t: &str) -> Result<(), String> {
    std::fs::create_dir_all(p.parent().unwrap()).and_then(|_| std::fs::write(p, t)).map_err(|e| format!("Couldn't write {}: {e}", p.display()))
}

pub struct Mod;
impl FromRequestParts<App> for Mod {
    type Rejection = Fail;
    async fn from_request_parts(p: &mut Parts, a: &App) -> Result<Self, Fail> {
        let local = p.extensions.get::<ConnectInfo<SocketAddr>>().is_some_and(|c| c.0.ip().is_loopback());
        let given = p.headers.get("x-relay-key").and_then(|h| h.to_str().ok()).unwrap_or("");
        let right = { let d = a.desk.lock().unwrap(); !d.key.is_empty() && crate::files::hash_bytes(d.key.as_bytes()) == crate::files::hash_bytes(given.as_bytes()) };
        if local && right && a.link.is_some() && store::settings(a)["claudeApp"] == true { Ok(Mod) } else { Err(denied()) }
    }
}
fn sid(s: &str) -> Result<(), Fail> { if uuid::Uuid::parse_str(s).is_ok() { Ok(()) } else { Err(missing("That chat doesn't exist.")) } }
fn host(a: &App) -> Result<crate::db::Device, Fail> { a.db.lock().unwrap().devices()?.into_iter().find(|d| d.is_host()).ok_or_else(denied) }
fn hidden(a: &App, s: &str) -> bool { a.db.lock().unwrap().excluded(s) }

/// What people in Relay see of a chat that is open in the Claude app.
fn view(id: &str, c: &Chat) -> Value {
    json!({ "session": id, "title": c.title, "state": if c.asks.iter().any(|x| x.done.is_none()) { "waiting" } else { &c.state }, "stopping": c.stop.is_some(), "canSend": c.sends,
        "asks": c.asks.iter().filter(|x| x.done.is_none()).map(|x| json!({ "id": x.id, "tool": x.tool, "input": x.input, "at": x.at })).collect::<Vec<_>>() })
}
fn tell(a: &App, id: &str) {
    let v = a.desk.lock().unwrap().chats.get(id).map(|c| view(id, c));
    a.live("chats.read", None, json!({ "t": "desk", "session": id, "chat": v }));
}
pub fn sweep(a: &App) {
    let gone: Vec<String> = {
        let mut d = a.desk.lock().unwrap();
        for c in d.chats.values_mut() { c.asks.retain(|x| now() - x.polled < 40_000); }
        let g: Vec<String> = d.chats.iter().filter(|(_, c)| now() - c.seen > GONE).map(|(k, _)| k.clone()).collect();
        for k in &g { d.chats.remove(k); }
        g
    };
    for g in gone { tell(a, &g); }
}

#[derive(Deserialize)] pub struct Poll { session: String, #[serde(default)] title: String, #[serde(default)] state: String, #[serde(default)] approvals: bool, #[serde(default)] sends: bool, #[serde(default)] done: Vec<String>, #[serde(default)] version: String, #[serde(default)] mark: String }
/// The mod's only read. Waits until something changes, so typing shows up at once without busy polling.
pub async fn poll(State(a): State<App>, _m: Mod, Json(p): Json<Poll>) -> Res {
    sid(&p.session)?;
    let changed = {
        let mut d = a.desk.lock().unwrap();
        let c = d.chats.entry(p.session.clone()).or_default();
        let new = c.seen == 0 || c.title != p.title || c.state != p.state || c.sends != p.sends;
        (c.title, c.state, c.approvals, c.version, c.seen) = (p.title.chars().take(120).collect(), p.state.chars().take(20).collect(), p.approvals, p.version.chars().take(20).collect(), now());
        c.sends = p.sends; c.out.retain(|x| p.sends && !p.done.contains(&x.0));
        new
    };
    if changed { tell(&a, &p.session); }
    let mut bus = a.bus.subscribe();
    let end = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let v = snapshot(&a, &p.session)?;
        let mark = crate::files::hash_bytes(v.to_string().as_bytes());
        if mark != p.mark || tokio::time::Instant::now() >= end {
            if let Some(c) = a.desk.lock().unwrap().chats.get_mut(&p.session) { c.stop = None; c.seen = now(); }
            let mut v = v; v["mark"] = json!(mark);
            return Ok(Json(v));
        }
        let _ = tokio::time::timeout_at(end, bus.recv()).await;
        tokio::time::sleep(Duration::from_millis(120)).await; // let a burst of typing settle into one answer
        bus = bus.resubscribe();
    }
}
fn snapshot(a: &App, s: &str) -> Result<Value, Fail> {
    let me = host(a)?;
    let shared = !hidden(a, s);
    let (text, by, files) = draft(a, s)?;
    let (people, spots, stop, send) = {
        let d = a.desk.lock().unwrap();
        let mut seen = std::collections::BTreeMap::new();
        for p in d.people.values().filter(|p| p["device"] != json!(me.id)) { seen.insert(p["device"].as_str().unwrap_or("").to_string(),
            json!({ "id": p["device"], "name": p["name"], "color": p["color"], "where": p["state"]["view"], "here": p["state"]["nav"]["id"] == json!(s), "wave": p["state"]["wave"] })); }
        let spots: Vec<Value> = d.people.values().filter(|p| p["device"] != json!(me.id) && p["state"]["nav"]["id"] == json!(s)).filter_map(|p| {
            let q = &p["state"]["spot"];
            Some(json!({ "id": p["device"], "name": p["name"], "color": p["color"], "message": q["a"].as_str()?.strip_prefix('m')?, "x": q["x"].as_f64()?.clamp(0.0, 1.0), "y": q["y"].as_f64()?.clamp(0.0, 1.0) }))
        }).collect();
        (seen.into_values().collect::<Vec<_>>(), if shared { spots } else { vec![] }, d.chats.get(s).and_then(|c| c.stop.clone()),
            d.chats.get(s).filter(|c| shared && c.sends).map(|c| c.out.iter().map(|x| json!({ "id": x.0, "by": x.1, "text": x.2 })).collect::<Vec<_>>()).unwrap_or_default())
    };
    let db = a.db.lock().unwrap();
    let mut q = db.c.prepare_cached("SELECT seq,data,ts FROM events WHERE kind='discussion' ORDER BY seq DESC LIMIT 30")?;
    let mut talk: Vec<Value> = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?.filter_map(Result::ok)
        .map(|(seq, d, ts)| { let d: Value = serde_json::from_str(&d).unwrap_or_default(); json!({ "seq": seq, "by": d["by"], "color": d["color"], "text": d["file"]["name"].as_str().map(|n| format!("sent {n}")).unwrap_or_else(|| d["text"].as_str().unwrap_or("").into()), "mine": d["device"] == json!(me.id), "ts": ts }) }).collect();
    talk.reverse();
    let waiting = db.devices()?.iter().filter(|d| d.status == "pending").count();
    Ok(json!({ "me": me.name, "people": people, "spots": spots, "draft": { "text": text, "by": by, "files": files }, "talk": talk, "shared": shared, "waiting": waiting, "stop": stop, "send": send, "update": a.desk.lock().unwrap().update }))
}
fn draft(a: &App, s: &str) -> Result<(String, Vec<String>, usize), Fail> {
    // Looking at a draft must not create one.
    let id = format!("chat-{s}");
    let known = a.drafts.lock().unwrap().contains_key(&id) || a.db.lock().unwrap().c.query_row("SELECT 1 FROM docs WHERE id=?1", [&id], |_| Ok(())).is_ok();
    if !known { return Ok((String::new(), vec![], 0)); }
    if !a.drafts.lock().unwrap().contains_key(&id) { a.with_draft(&id, |_| ())?; }
    let g = a.drafts.lock().unwrap();
    let Some(d) = g.get(&id) else { return Ok((String::new(), vec![], 0)) };
    let (t, f) = (d.doc.get_or_insert_text("t"), d.doc.get_or_insert_array("files"));
    let txn = d.doc.transact();
    let mut by: Vec<String> = d.contributors.iter().cloned().collect(); by.sort();
    // A draft of only blank lines isn't a draft.
    Ok((t.get_string(&txn).trim().to_string(), by, f.len(&txn) as usize))
}

#[derive(Deserialize)] pub struct Do { session: String, action: String, #[serde(default)] text: String, #[serde(default)] on: bool }
pub async fn act(State(a): State<App>, _m: Mod, Json(p): Json<Do>) -> Res {
    sid(&p.session)?;
    let me = host(&a)?;
    let id = format!("chat-{}", p.session);
    match p.action.as_str() {
        "say" => {
            let t = p.text.trim();
            if t.is_empty() || t.len() > 8000 { return Err("Messages can be up to 8,000 characters.".to_string().into()); }
            a.event(None, "discussion", json!({ "text": t, "by": me.name, "color": me.color, "device": me.id }))?;
            Ok(Json(json!({ "ok": true })))
        }
        "add" => {
            if p.text.trim().is_empty() || p.text.len() > 100_000 { return Err("That text is empty or too long.".to_string().into()); }
            let up = a.with_draft(&id, |d| {
                let t = d.doc.get_or_insert_text("t");
                let mut txn = d.doc.transact_mut();
                let n = t.len(&txn);
                t.insert(&mut txn, n, &format!("{}{}", if n > 0 { "\n" } else { "" }, p.text));
                d.contributors.insert(me.name.clone());
                txn.encode_update_v1()
            })?;
            a.live("collab", None, json!({ "t": "doc", "doc": id, "update": b64(&up) }));
            Ok(Json(json!({ "ok": true })))
        }
        "take" => {
            let (text, by, files) = a.take_draft(&id, true)?;
            let mut paths = vec![];
            for f in files {
                let row = a.db.lock().unwrap().c.query_row("SELECT sha256,name FROM artifacts WHERE id=?1", [&f], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
                let Ok((sha, name)) = row else { continue };
                if let Some(p) = store::for_claude(&a, &f, &sha, &name) { paths.push(p.to_string_lossy().to_string()); }
            }
            Ok(Json(json!({ "text": text, "by": by, "files": paths })))
        }
        "wave" | "touch" => {
            a.live("collab", None, json!({ "t": "nudge", "kind": p.action, "by": me.name, "to": if p.action == "touch" { json!(p.text) } else { Value::Null } }));
            Ok(Json(json!({ "ok": true })))
        }
        "share" => {
            {
                let db = a.db.lock().unwrap();
                if p.on { db.c.execute("DELETE FROM excluded WHERE session=?1", [&p.session])?; } else { db.c.execute("INSERT OR IGNORE INTO excluded VALUES(?1)", [&p.session])?; }
                db.audit(&me.id, if p.on { "chat.share" } else { "chat.exclude" }, &p.session, "claude app");
            }
            if !p.on && let Some(c) = a.desk.lock().unwrap().chats.get_mut(&p.session) { c.asks.clear(); c.out.clear(); }
            let _ = a.bus.send(crate::Bus::Policy);
            Ok(Json(json!({ "ok": true })))
        }
        _ => Err("Unknown action.".to_string().into()),
    }
}

#[derive(Deserialize)] pub struct AskReq { session: String, #[serde(default)] id: String, #[serde(default)] tool: String, #[serde(default)] input: Value, #[serde(default)] cancel: bool }
/// Offers one permission request to people allowed to answer it, and waits a little for an answer.
/// The dialog in the Claude app stays the host's own. No answer here never means yes.
pub async fn ask(State(a): State<App>, _m: Mod, Json(p): Json<AskReq>) -> Res {
    sid(&p.session)?;
    let off = Json(json!({ "off": true }));
    let id = {
        let secret_chat = hidden(&a, &p.session);
        let mut d = a.desk.lock().unwrap();
        let Some(c) = d.chats.get_mut(&p.session) else { return Ok(off) };
        if p.cancel { c.asks.retain(|x| x.id != p.id); drop(d); tell(&a, &p.session); return Ok(off); }
        if secret_chat || !c.approvals { c.asks.clear(); return Ok(off); }
        if p.id.is_empty() {
            if c.asks.len() >= 20 || p.input.to_string().len() > 400_000 { return Ok(off); }
            let id = secret()[..24].to_string();
            c.asks.push(Ask { id: id.clone(), tool: p.tool.chars().take(200).collect(), input: p.input.clone(), at: now(), polled: now(), done: None });
            id
        } else { p.id.clone() }
    };
    if p.id.is_empty() { tell(&a, &p.session); }
    let mut bus = a.bus.subscribe();
    let end = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        {
            let mut d = a.desk.lock().unwrap();
            let Some(c) = d.chats.get_mut(&p.session) else { return Ok(off) };
            let Some(i) = c.asks.iter().position(|x| x.id == id) else { return Ok(off) };
            c.asks[i].polled = now(); c.seen = now();
            if let Some((allow, by, answers)) = c.asks[i].done.clone() { c.asks.remove(i); return Ok(Json(json!({ "id": id, "allow": allow, "by": by, "answers": answers }))); }
        }
        if tokio::time::Instant::now() >= end { return Ok(Json(json!({ "id": id }))); }
        let _ = tokio::time::timeout_at(end, bus.recv()).await;
    }
}

/// Whether the mod is installed, and whether Claude still has to be restarted to load it.
pub async fn setup(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let on = store::settings(&a)["claudeApp"] == true;
    let installed = a.link.as_ref().is_some_and(|l| FILES.iter().all(|(n, t)| std::fs::read_to_string(l.skills.join(NAME).join(n)).is_ok_and(|x| x == *t)));
    let g = a.desk.lock().unwrap();
    let open: Vec<&Chat> = g.chats.values().filter(|c| now() - c.seen <= GONE).collect();
    let old = open.iter().filter(|c| c.version != env!("CARGO_PKG_VERSION")).count();
    Ok(Json(json!({ "available": a.link.is_some(), "on": on, "installed": installed, "chats": open.len(), "restart": on && installed && (open.is_empty() || old > 0) })))
}

// --- for people in Relay ---------------------------------------------------------------------
pub async fn list(State(a): State<App>, d: Auth) -> Res {
    d.need("chats.read")?;
    sweep(&a);
    let all: Vec<(String, Value)> = a.desk.lock().unwrap().chats.iter().map(|(k, c)| (k.clone(), view(k, c))).collect();
    Ok(Json(json!(all.into_iter().filter(|(k, _)| d.0.is_host() || !hidden(&a, k)).map(|(_, v)| v).collect::<Vec<_>>())))
}
#[derive(Deserialize)] pub struct Decide { session: String, id: String, allow: bool, #[serde(default)] answers: Value }
pub async fn decide(State(a): State<App>, d: Auth, Json(p): Json<Decide>) -> Res {
    d.need("agent.approve")?; chat_access(&a, &d, &p.session)?;
    let tool = {
        let mut g = a.desk.lock().unwrap();
        let x = g.chats.get_mut(&p.session).filter(|c| c.approvals).and_then(|c| c.asks.iter_mut().find(|x| x.id == p.id && x.done.is_none()))
            .ok_or("That request was already resolved.".to_string())?;
        x.done = Some((p.allow, d.0.name.clone(), p.answers)); // first answer wins
        x.tool.clone()
    };
    a.db.lock().unwrap().audit(&d.0.id, if p.allow { "app.allow" } else { "app.deny" }, &tool, "ok");
    tell(&a, &p.session);
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] pub struct Stop { session: String }
pub async fn stop(State(a): State<App>, d: Auth, Json(p): Json<Stop>) -> Res {
    d.need("agent.stop")?; chat_access(&a, &d, &p.session)?;
    a.desk.lock().unwrap().chats.get_mut(&p.session).filter(|c| c.state != "idle").ok_or("Claude isn't working in that chat.".to_string())?.stop = Some(d.0.name.clone());
    a.db.lock().unwrap().audit(&d.0.id, "app.stop", &p.session, "ok");
    tell(&a, &p.session);
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] pub struct Send { session: String, text: String }
/// A friend's message for a chat where the host switched this on. The mod sends it, marked as the friend's.
pub async fn send(State(a): State<App>, d: Auth, Json(p): Json<Send>) -> Res {
    d.need("collab")?; d.need("chats.read")?; chat_access(&a, &d, &p.session)?;
    let t = p.text.trim();
    if t.is_empty() || t.len() > 100_000 { return Err("That message is empty or too long.".to_string().into()); }
    {
        let mut g = a.desk.lock().unwrap();
        let c = g.chats.get_mut(&p.session).filter(|c| c.sends && now() - c.seen < GONE).ok_or("The host hasn't turned on messages for this chat.".to_string())?;
        if c.out.len() >= 20 { return Err("Wait for your earlier messages to arrive first.".to_string().into()); }
        c.out.push((secret()[..24].to_string(), d.0.name.clone(), t.to_string()));
    }
    a.db.lock().unwrap().audit(&d.0.id, "app.send", &p.session, "ok");
    tell(&a, &p.session);
    Ok(Json(json!({ "ok": true })))
}
