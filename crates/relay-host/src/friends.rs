//! Chats a friend shows this host from their own Claude. A small add-on in the friend's Claude sends them; no Relay runs there.
//! Such a device can do this and nothing else (see `Auth`). Chats are kept in memory only, and only the host can read them.
use crate::{App, api::{Auth, Fail, Res, denied, missing}, db::now, secret};
use axum::{Json, extract::{Path, State}};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};

pub const SHOW: &str = "chats.show";
/// The only routes a device that shows its chats may use.
pub const ROUTES: &[&str] = &["/api/me", "/api/friends/push", "/api/friends/pull", "/api/friends/hide", "/api/friends/ask", "/api/friends/give", "/api/friends/room"];
const LIVE: i64 = 30_000;
struct Ask { id: String, tool: String, input: Value, more: Value, polled: i64, done: Option<(bool, Value, Value)> }
pub struct Chat { info: Value, wants: Vec<(String, Value)>, stop: bool, can_approve: bool, asks: Vec<Ask>, title: String, state: String, can_send: bool, messages: Value, seen: i64, rev: i64, out: Vec<(String, String)> }
pub type Chats = HashMap<(String, String), Chat>;

fn sid(s: &str) -> Result<(), Fail> { if uuid::Uuid::parse_str(s).is_ok() { Ok(()) } else { Err(missing("That chat doesn't exist.")) } }
fn friend(d: &Auth) -> Result<&str, Fail> { if d.0.is_host() { Err(denied()) } else { d.need(SHOW).map(|d| d.id.as_str()) } }
fn host_name(a: &App) -> String { a.db.lock().unwrap().devices().ok().and_then(|l| l.into_iter().find(|d| d.is_host())).map(|d| d.name).unwrap_or_default() }

#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct Push { session: String, #[serde(default)] title: String, #[serde(default)] state: String, #[serde(default)] can_send: bool, #[serde(default)] can_approve: bool, messages: Option<Vec<Value>>, info: Option<Value> }
pub async fn push(State(a): State<App>, d: Auth, Json(p): Json<Push>) -> Res {
    let me = friend(&d)?; sid(&p.session)?;
    let known = {
        let mut g = a.friends.lock().unwrap();
        let k = (me.to_string(), p.session.clone());
        if !g.contains_key(&k) && g.keys().filter(|x| x.0 == me).count() >= 50 { return Err("That's too many chats at once. Hide some first.".to_string().into()); }
        let c = g.entry(k).or_insert(Chat { info: Value::Null, wants: vec![], stop: false, can_approve: false, asks: vec![], title: String::new(), state: String::new(), can_send: false, messages: Value::Null, seen: 0, rev: 0, out: vec![] });
        (c.title, c.state, c.can_send, c.can_approve, c.seen) = (p.title.chars().take(120).collect(), p.state.chars().take(20).collect(), p.can_send, p.can_approve, now());
        if !p.can_approve { c.asks.clear(); }
        if !p.can_send { c.out.clear(); }
        if let Some(i) = p.info && i.to_string().len() < 20_000 { c.info = i; }
        if let Some(m) = p.messages { c.messages = json!(m); c.rev += 1; }
        !c.messages.is_null()
    };
    Ok(Json(json!({ "host": host_name(&a), "known": known }))) // not known: Relay restarted, so send the whole chat again
}
#[derive(Deserialize)] pub struct Pull { session: String, #[serde(default)] room: Option<i64>, #[serde(default)] done: Vec<String> }
/// Waits for the host's messages. Each one is offered until the add-on says it has it.
pub async fn pull(State(a): State<App>, d: Auth, Json(p): Json<Pull>) -> Res {
    let me = friend(&d)?.to_string(); sid(&p.session)?;
    let k = (me, p.session);
    let end = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let mut bus = a.bus.subscribe(); // before looking, so nothing falls between the two
        {
            let room = p.room.and_then(|r| room_view(&a, &k.0, false, r));
            let mut g = a.friends.lock().unwrap();
            let Some(c) = g.get_mut(&k) else { return Ok(Json(json!({ "send": [], "room": room }))) };
            c.seen = now(); c.out.retain(|x| !p.done.contains(&x.0));
            if room.is_some() || !c.out.is_empty() || c.stop || !c.wants.is_empty() || tokio::time::Instant::now() >= end { let stop = std::mem::take(&mut c.stop); return Ok(Json(json!({ "stop": stop, "room": room, "wants": std::mem::take(&mut c.wants).into_iter().map(|w| json!({ "id": w.0, "chat": w.1["chat"].as_str().unwrap_or(""), "want": w.1 })).collect::<Vec<_>>(), "send": c.out.iter().map(|x| json!({ "id": x.0, "text": x.1 })).collect::<Vec<_>>() }))); }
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

#[derive(Deserialize)] pub struct AskReq { session: String, #[serde(default)] id: String, #[serde(default)] tool: String, #[serde(default)] input: Value, #[serde(default)] more: Value, #[serde(default)] cancel: bool }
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
            c.asks.push(Ask { id: id.clone(), tool: p.tool.chars().take(200).collect(), input: p.input.clone(), more: if p.more.to_string().len() < 5_000 { p.more.clone() } else { Value::Null }, polled: now(), done: None });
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
            if let Some((allow, answers, extra)) = c.asks[i].done.clone() { c.asks.remove(i); drop(g); return Ok(Json(json!({ "id": id, "allow": allow, "answers": answers, "extra": extra, "by": host_name(&a) }))); }
        }
        if tokio::time::Instant::now() >= end { return Ok(Json(json!({ "id": id }))); }
        let _ = tokio::time::timeout_at(end, bus.recv()).await;
    }
}

// --- for the host ----------------------------------------------------------------------------
fn view(k: &(String, String), c: &Chat, name: &str, color: &str) -> Value {
    json!({ "id": format!("{}~{}", k.0, k.1), "friend": name, "color": color, "title": c.title, "state": c.state, "canSend": c.can_send, "live": now() - c.seen < LIVE, "rev": c.rev, "queued": c.out.len(), "canApprove": c.can_approve, "info": c.info,
        "asks": c.asks.iter().filter(|x| x.done.is_none() && now() - x.polled < 40_000).map(|x| json!({ "id": x.id, "tool": x.tool, "input": x.input, "more": x.more })).collect::<Vec<_>>() })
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
#[derive(Deserialize)] pub struct Decide { ask: String, allow: bool, #[serde(default)] answers: Value, #[serde(default)] extra: Value }
pub async fn decide(State(a): State<App>, d: Auth, Path(id): Path<String>, Json(p): Json<Decide>) -> Res {
    d.need("admin")?;
    let k = key(&id)?;
    let tool = {
        let mut g = a.friends.lock().unwrap();
        let x = g.get_mut(&k).filter(|c| c.can_approve).and_then(|c| c.asks.iter_mut().find(|x| x.id == p.ask && x.done.is_none() && now() - x.polled < 40_000)).ok_or("That request was already answered.".to_string())?;
        x.done = Some((p.allow, p.answers, p.extra)); x.tool.clone()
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
/// The friend's saved chats, or one of them.
pub async fn past(State(a): State<App>, d: Auth, Path(device): Path<String>, axum::extract::Query(p): axum::extract::Query<Past>) -> Res {
    d.need("admin")?;
    want(a, device, String::new(), json!({ "kind": "past", "chat": p.chat })).await
}
#[derive(Deserialize)] pub struct Do { #[serde(default)] session: String, want: Value }
/// Something for the friend's add-on to look up. The add-on decides what it answers; this only carries the question.
pub async fn ask_for(State(a): State<App>, d: Auth, Path(device): Path<String>, Json(p): Json<Do>) -> Res {
    d.need("admin")?;
    let kind = p.want["kind"].as_str().unwrap_or("").chars().take(20).collect::<String>();
    a.db.lock().unwrap().audit(&d.0.id, "friend.want", &kind, "ok");
    want(a, device, p.session, p.want).await
}
/// Any chat the friend has open can answer, unless one is named. Nothing is stored here.
async fn want(a: App, device: String, session: String, w: Value) -> Res {
    if !a.db.lock().unwrap().device(&device).is_some_and(|d| d.can(SHOW)) { return Err(missing("That friend isn't connected any more.")); }
    let id = secret()[..24].to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let mut g = a.friends.lock().unwrap();
        let c = g.iter_mut().filter(|(k, c)| k.0 == device && (session.is_empty() || k.1 == session) && c.can_send && now() - c.seen < LIVE).max_by_key(|(_, c)| c.seen).map(|(_, c)| c).ok_or("Your friend needs one Claude Code chat open for this.".to_string())?;
        c.wants.push((id.clone(), w));
        a.friend_wants.lock().unwrap().insert((device.clone(), id.clone()), tx);
    }
    let _ = a.bus.send(crate::Bus::Policy);
    let got = tokio::time::timeout(Duration::from_secs(25), rx).await;
    a.friend_wants.lock().unwrap().remove(&(device, id));
    match got { Ok(Ok(v)) => Ok(Json(v)), _ => Err("Your friend's PC took too long to answer. Try again.".to_string().into()) }
}

// --- the shared space: lists, side chat and who is doing what -------------------------------------
/// One per friend. Items are saved on the host's PC; what someone is doing right now is not.
#[derive(Default)] pub struct Room { rev: i64, items: Vec<Value>, here: [(Value, i64); 2] }
pub type Rooms = Option<HashMap<String, Room>>;
const KINDS: &[&str] = &["talk", "wave", "react", "pin", "log", "todo", "idea", "decision", "link", "bug", "goal", "read", "prompt"];
fn file(a: &App) -> std::path::PathBuf { a.data.join("rooms.json") }
fn with_room<T>(a: &App, device: &str, f: impl FnOnce(&mut Room) -> (T, bool)) -> T {
    let mut g = a.rooms.lock().unwrap();
    let all = g.get_or_insert_with(|| std::fs::read(file(a)).ok().and_then(|b| serde_json::from_slice::<HashMap<String, Vec<Value>>>(&b).ok()).unwrap_or_default().into_iter().map(|(k, items)| (k, Room { rev: 1, items, ..Default::default() })).collect());
    let (out, save) = f(all.entry(device.to_string()).or_default());
    if save { let _ = std::fs::write(file(a), serde_json::to_vec(&all.iter().map(|(k, r)| (k, &r.items)).collect::<HashMap<_, _>>()).unwrap_or_default()); }
    out
}
pub fn forget(a: &App, device: &str) { with_room(a, device, |r| { *r = Room::default(); ((), true) }) }
fn room_view(a: &App, device: &str, host: bool, rev: i64) -> Option<Value> {
    with_room(a, device, |r| {
        let (them, at) = &r.here[if host { 1 } else { 0 }];
        ((r.rev != rev).then(|| json!({ "rev": r.rev, "items": r.items, "them": if now() - at < 45_000 { them.clone() } else { Value::Null } })), false)
    })
}
#[derive(Deserialize)] pub struct Op { #[serde(rename = "do")] act: String, #[serde(default)] id: String, #[serde(default)] kind: String, text: Option<String>, done: Option<bool>, data: Option<Value> }
#[derive(Deserialize)] pub struct RoomReq { #[serde(default)] rev: i64, op: Option<Op>, here: Option<Value> }
fn room(a: &App, device: &str, d: &Auth, host: bool, p: RoomReq) -> Res {
    let by = d.0.name.clone();
    let (changed, bad) = with_room(a, device, |r| {
        let (mut changed, mut save) = (false, false);
        if let Some(h) = p.here && h.to_string().len() < 4_000 {
            let mine = &mut r.here[if host { 0 } else { 1 }];
            if mine.0 != h || now() - mine.1 > 45_000 { changed = true; }
            *mine = (h, now());
        }
        if let Some(o) = p.op {
            let text = o.text.map(|t| t.trim().chars().take(4000).collect::<String>());
            let data = o.data.filter(|v| v.to_string().len() < 4_000);
            match o.act.as_str() {
                "add" if KINDS.contains(&o.kind.as_str()) => {
                    r.items.push(json!({ "id": secret()[..16].to_string(), "by": by, "host": host, "kind": o.kind, "text": text.unwrap_or_default(), "data": data, "done": false, "ts": now() }));
                    while r.items.len() > 400 { // the oldest history goes first, then the oldest of anything
                        let at = r.items.iter().position(|x| ["log", "wave", "react", "talk"].contains(&x["kind"].as_str().unwrap_or(""))).unwrap_or(0);
                        r.items.remove(at);
                    }
                    save = true;
                }
                "set" => if let Some(x) = r.items.iter_mut().find(|x| x["id"] == o.id.as_str() && x["kind"] != "log") {
                    if let Some(t) = text { x["text"] = json!(t); }
                    if let Some(v) = o.done { x["done"] = json!(v); }
                    if let Some(v) = data { x["data"] = v; }
                    save = true;
                },
                "del" => { let n = r.items.len(); r.items.retain(|x| x["id"] != o.id.as_str() || x["kind"] == "log"); save = r.items.len() != n; }
                _ => return ((false, true), false),
            }
        }
        if changed || save { r.rev += 1; }
        ((changed || save, false), save)
    });
    if bad { return Err("That can't be added here.".to_string().into()); }
    if changed { let _ = a.bus.send(crate::Bus::Policy); }
    Ok(Json(room_view(a, device, host, p.rev).unwrap_or(json!({ "rev": p.rev }))))
}
pub async fn room_friend(State(a): State<App>, d: Auth, Json(p): Json<RoomReq>) -> Res { let me = friend(&d)?.to_string(); room(&a, &me, &d, false, p) }
pub async fn room_host(State(a): State<App>, d: Auth, Path(device): Path<String>, Json(p): Json<RoomReq>) -> Res {
    d.need("admin")?;
    if !a.db.lock().unwrap().device(&device).is_some_and(|d| d.can(SHOW)) { return Err(missing("That friend isn't connected any more.")); }
    room(&a, &device, &d, true, p)
}
