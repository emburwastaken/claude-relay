//! Chats a friend shows this host from their own Claude. A small add-on in the friend's Claude sends them; no Relay runs there.
//! Such a device can do this and nothing else (see `Auth`). Chats are kept in memory only, and only the host can read them.
use crate::{App, api::{Auth, Fail, Res, denied, missing}, db::now, secret};
use axum::{Json, extract::{Path, State}};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};

pub const SHOW: &str = "chats.show";
/// The only routes a device that shows its chats may use.
pub const ROUTES: &[&str] = &["/api/me", "/api/friends/push", "/api/friends/pull", "/api/friends/hide", "/api/friends/ask", "/api/friends/give"];
const LIVE: i64 = 30_000;
struct Ask { id: String, tool: String, input: Value, polled: i64, done: Option<(bool, Value)> }
pub struct Chat { wants: Vec<(String, String)>, stop: bool, can_approve: bool, asks: Vec<Ask>, title: String, state: String, can_send: bool, messages: Value, seen: i64, rev: i64, out: Vec<(String, String)> }
pub type Chats = HashMap<(String, String), Chat>;

fn sid(s: &str) -> Result<(), Fail> { if uuid::Uuid::parse_str(s).is_ok() { Ok(()) } else { Err(missing("That chat doesn't exist.")) } }
fn friend(d: &Auth) -> Result<&str, Fail> { if d.0.is_host() { Err(denied()) } else { d.need(SHOW).map(|d| d.id.as_str()) } }
fn host_name(a: &App) -> String { a.db.lock().unwrap().devices().ok().and_then(|l| l.into_iter().find(|d| d.is_host())).map(|d| d.name).unwrap_or_default() }

#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct Push { session: String, #[serde(default)] title: String, #[serde(default)] state: String, #[serde(default)] can_send: bool, #[serde(default)] can_approve: bool, messages: Option<Vec<Value>> }
pub async fn push(State(a): State<App>, d: Auth, Json(p): Json<Push>) -> Res {
    let me = friend(&d)?; sid(&p.session)?;
    let known = {
        let mut g = a.friends.lock().unwrap();
        let k = (me.to_string(), p.session.clone());
        if !g.contains_key(&k) && g.keys().filter(|x| x.0 == me).count() >= 50 { return Err("That's too many chats at once. Hide some first.".to_string().into()); }
        let c = g.entry(k).or_insert(Chat { wants: vec![], stop: false, can_approve: false, asks: vec![], title: String::new(), state: String::new(), can_send: false, messages: Value::Null, seen: 0, rev: 0, out: vec![] });
        (c.title, c.state, c.can_send, c.can_approve, c.seen) = (p.title.chars().take(120).collect(), p.state.chars().take(20).collect(), p.can_send, p.can_approve, now());
        if !p.can_approve { c.asks.clear(); }
        if !p.can_send { c.out.clear(); }
        if let Some(m) = p.messages { c.messages = json!(m); c.rev += 1; }
        !c.messages.is_null()
    };
    Ok(Json(json!({ "host": host_name(&a), "known": known }))) // not known: Relay restarted, so send the whole chat again
}
#[derive(Deserialize)] pub struct Pull { session: String, #[serde(default)] done: Vec<String> }
/// Waits for the host's messages. Each one is offered until the add-on says it has it.
pub async fn pull(State(a): State<App>, d: Auth, Json(p): Json<Pull>) -> Res {
    let me = friend(&d)?.to_string(); sid(&p.session)?;
    let k = (me, p.session);
    let end = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let mut bus = a.bus.subscribe(); // before looking, so nothing falls between the two
        {
            let mut g = a.friends.lock().unwrap();
            let Some(c) = g.get_mut(&k) else { return Ok(Json(json!({ "send": [] }))) };
            c.seen = now(); c.out.retain(|x| !p.done.contains(&x.0));
            if !c.out.is_empty() || c.stop || !c.wants.is_empty() || tokio::time::Instant::now() >= end { let stop = std::mem::take(&mut c.stop); return Ok(Json(json!({ "stop": stop, "wants": std::mem::take(&mut c.wants).into_iter().map(|w| json!({ "id": w.0, "chat": w.1 })).collect::<Vec<_>>(), "send": c.out.iter().map(|x| json!({ "id": x.0, "text": x.1 })).collect::<Vec<_>>() }))); }
        }
        let _ = tokio::time::timeout_at(end, bus.recv()).await;
        if !a.db.lock().unwrap().device(&d.0.id).is_some_and(|d| d.can(SHOW)) { return Err(denied()); }
    }
}
#[derive(Deserialize)] pub struct Give { id: String, data: Value }
pub async fn give(State(a): State<App>, d: Auth, Json(p): Json<Give>) -> Res {
    let me = friend(&d)?;
    // Only an answer this PC is waiting for, from the friend it asked.
    if let Some(tx) = a.friend_wants.lock().unwrap().remove(&(me.to_string(), p.id)) { let _ = tx.send(p.data); }
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] pub struct Hide { #[serde(default)] session: String }
/// One chat, or all of them when no chat is named.
pub async fn hide(State(a): State<App>, d: Auth, Json(p): Json<Hide>) -> Res {
    let me = friend(&d)?;
    a.friends.lock().unwrap().retain(|k, _| k.0 != me || !(p.session.is_empty() || k.1 == p.session));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)] pub struct AskReq { session: String, #[serde(default)] id: String, #[serde(default)] tool: String, #[serde(default)] input: Value, #[serde(default)] cancel: bool }
/// Offers one permission request to the host and waits a little. No answer never means yes, and the friend's own dialog stays open.
pub async fn ask(State(a): State<App>, d: Auth, Json(p): Json<AskReq>) -> Res {
    let me = friend(&d)?.to_string(); sid(&p.session)?;
    let (k, off) = ((me, p.session.clone()), Json(json!({ "off": true })));
    let id = {
        let mut g = a.friends.lock().unwrap();
        let Some(c) = g.get_mut(&k).filter(|c| c.can_approve) else { return Ok(off) };
        if p.cancel { c.asks.retain(|x| x.id != p.id); return Ok(off); }
        if p.id.is_empty() {
            if c.asks.len() >= 20 || p.input.to_string().len() > 400_000 { return Ok(off); }
            let id = secret()[..24].to_string();
            c.asks.push(Ask { id: id.clone(), tool: p.tool.chars().take(200).collect(), input: p.input.clone(), polled: now(), done: None });
            id
        } else { p.id.clone() }
    };
    let end = tokio::time::Instant::now() + Duration::from_secs(8);
    loop {
        let mut bus = a.bus.subscribe();
        {
            if !a.db.lock().unwrap().device(&d.0.id).is_some_and(|d| d.can(SHOW)) { return Err(denied()); }
            let mut g = a.friends.lock().unwrap();
            let Some(c) = g.get_mut(&k).filter(|c| c.can_approve) else { return Ok(off) };
            let Some(i) = c.asks.iter().position(|x| x.id == id) else { return Ok(off) };
            c.asks[i].polled = now(); c.seen = now();
            if let Some((allow, answers)) = c.asks[i].done.clone() { c.asks.remove(i); drop(g); return Ok(Json(json!({ "id": id, "allow": allow, "answers": answers, "by": host_name(&a) }))); }
        }
        if tokio::time::Instant::now() >= end { return Ok(Json(json!({ "id": id }))); }
        let _ = tokio::time::timeout_at(end, bus.recv()).await;
    }
}

// --- for the host ----------------------------------------------------------------------------
fn view(k: &(String, String), c: &Chat, name: &str, color: &str) -> Value {
    json!({ "id": format!("{}~{}", k.0, k.1), "friend": name, "color": color, "title": c.title, "state": c.state, "canSend": c.can_send, "live": now() - c.seen < LIVE, "rev": c.rev, "queued": c.out.len(), "canApprove": c.can_approve,
        "asks": c.asks.iter().filter(|x| x.done.is_none() && now() - x.polled < 40_000).map(|x| json!({ "id": x.id, "tool": x.tool, "input": x.input })).collect::<Vec<_>>() })
}
pub async fn list(State(a): State<App>, d: Auth) -> Res {
    d.need("admin")?;
    let people: HashMap<String, (String, String)> = a.db.lock().unwrap().devices()?.into_iter().filter(|x| x.can(SHOW)).map(|x| (x.id, (x.name, x.color))).collect();
    let mut g = a.friends.lock().unwrap();
    g.retain(|k, _| people.contains_key(&k.0)); // a removed friend's chats go too
    let mut l: Vec<Value> = g.iter().map(|(k, c)| { let (n, col) = &people[&k.0]; view(k, c, n, col) }).collect();
    l.sort_by_key(|v| v["id"].as_str().unwrap_or("").to_string());
    Ok(Json(json!(l)))
}
fn key(id: &str) -> Result<(String, String), Fail> { id.split_once('~').map(|(x, y)| (x.to_string(), y.to_string())).ok_or_else(|| missing("That chat isn't being shown any more.")) }
pub async fn read(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("admin")?;
    let k = key(&id)?;
    if !a.db.lock().unwrap().device(&k.0).is_some_and(|d| d.can(SHOW)) { return Err(missing("That chat isn't being shown any more.")); }
    a.friends.lock().unwrap().get(&k).map(|c| Json(json!({ "rev": c.rev, "messages": c.messages }))).ok_or_else(|| missing("That chat isn't being shown any more."))
}
#[derive(Deserialize)] pub struct Send { text: String }
pub async fn send(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(p): Json<Send>) -> Res {
    d.need("admin")?;
    let (k, t) = (key(&id)?, p.text.trim());
    if t.is_empty() || t.len() > 100_000 { return Err("That message is empty or too long.".to_string().into()); }
    {
        let mut g = a.friends.lock().unwrap();
        let c = g.get_mut(&k).ok_or_else(|| missing("That chat isn't being shown any more."))?;
        if !c.can_send { return Err("Your friend hasn't turned on messages from you.".to_string().into()); }
        if now() - c.seen >= LIVE { return Err("That chat isn't open on your friend's PC right now.".to_string().into()); }
        if c.out.len() >= 20 { return Err("Wait for your earlier messages to arrive first.".to_string().into()); }
        c.out.push((secret()[..24].to_string(), t.to_string()));
    }
    a.db.lock().unwrap().audit(&d.0.id, "friend.send", &k.1, "ok");
    let _ = a.bus.send(crate::Bus::Policy); // wakes the waiting add-on
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] pub struct Decide { ask: String, allow: bool, #[serde(default)] answers: Value }
pub async fn decide(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(p): Json<Decide>) -> Res {
    d.need("admin")?;
    let k = key(&id)?;
    let tool = {
        let mut g = a.friends.lock().unwrap();
        let x = g.get_mut(&k).filter(|c| c.can_approve).and_then(|c| c.asks.iter_mut().find(|x| x.id == p.ask && x.done.is_none() && now() - x.polled < 40_000)).ok_or("That request was already answered.".to_string())?;
        x.done = Some((p.allow, p.answers)); x.tool.clone()
    };
    a.db.lock().unwrap().audit(&d.0.id, if p.allow { "friend.allow" } else { "friend.deny" }, &tool, "ok");
    let _ = a.bus.send(crate::Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}
pub async fn stop(State(a): State<App>, d: Auth, Path(id): Path<String>) -> Res {
    d.need("admin")?;
    let k = key(&id)?;
    a.friends.lock().unwrap().get_mut(&k).filter(|c| c.can_send && c.state != "idle").ok_or("Claude isn't working in that chat.".to_string())?.stop = true;
    a.db.lock().unwrap().audit(&d.0.id, "friend.stop", &k.1, "ok");
    let _ = a.bus.send(crate::Bus::Policy);
    Ok(Json(json!({ "ok": true })))
}
#[derive(Deserialize)] pub struct Past { #[serde(default)] chat: String }
/// The friend's saved chats, or one of them. Any chat they have open answers, and nothing is stored here.
pub async fn past(State(a): State<App>, d: Auth, Path(device): Path<String>, axum::extract::Query(p): axum::extract::Query<Past>) -> Res {
    d.need("admin")?;
    if !a.db.lock().unwrap().device(&device).is_some_and(|d| d.can(SHOW)) { return Err(missing("That friend isn't connected any more.")); }
    let id = secret()[..24].to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut g = a.friends.lock().unwrap();
        let c = g.iter_mut().filter(|(k, c)| k.0 == device && c.can_send && now() - c.seen < LIVE).max_by_key(|(_, c)| c.seen).map(|(_, c)| c).ok_or("Your friend needs one Claude Code chat open for this.".to_string())?;
        c.wants.push((id.clone(), p.chat));
        a.friend_wants.lock().unwrap().insert((device.clone(), id.clone()), tx);
    }
    let _ = a.bus.send(crate::Bus::Policy);
    let got = tokio::time::timeout(Duration::from_secs(25), rx).await;
    a.friend_wants.lock().unwrap().remove(&(device, id));
    match got { Ok(Ok(v)) => Ok(Json(v)), _ => Err("Your friend's PC took too long to answer. Try again.".to_string().into()) }
}
