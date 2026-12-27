//! Claude Relay host: the single authority for identity, policy, ordering and persistence.
pub mod db; pub mod files; pub mod worker; mod api; pub mod desk; pub mod friends; mod store; mod work; mod ws;
use db::{Db, Device, now};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;
use worker::{FromWorker, Worker};
use yrs::{Array, GetString, ReadTxn, Text, Transact};

pub const PROTOCOL: u32 = 1;
pub const GUEST_CAPS: &[&str] = &["chats.read", "collab", "discuss", "files.read", "files.write", "files.manage", "files.download", "agent.approve", "agent.stop",
    "chats.organize", "dev.build", "dev.git"];
/// Controls supplied by the desktop app, such as startup and notifications.
pub type Shell = Arc<dyn Fn(&str, Value) -> Result<Value, String> + Send + Sync>;

pub struct Config { pub data: PathBuf, pub ui: PathBuf, pub node: PathBuf, pub worker: PathBuf, pub port: u16, pub listen: Vec<IpAddr>, pub link: Option<desk::Link> }

#[derive(Clone, Debug)]
pub enum Bus {
    Event { seq: i64, run: Option<String>, kind: String, data: Value, ts: i64 },
    Live { cap: &'static str, run: Option<String>, msg: Value },
    Policy,
    /// Sharing was turned off: every other PC is cut off.
    Closed,
}
impl Bus {
    fn doc(&self) -> Option<&str> { match self { Bus::Live { msg, .. } if msg["t"] == "doc" || msg["t"] == "saved" => msg["doc"].as_str(), _ => None } }
}
pub struct Ask { pub run: String, pub question: bool }
pub struct Draft { pub doc: yrs::Doc, pub contributors: HashSet<String> }
pub struct Ticket { pub artifact: String, pub device: String, pub expires: i64 }

pub struct Inner {
    pub db: Mutex<Db>, pub bus: broadcast::Sender<Bus>, pub worker: Worker, pub data: PathBuf,
    pub asks: Mutex<HashMap<String, Ask>>, pub drafts: Mutex<HashMap<String, Draft>>,
    pub tickets: Mutex<HashMap<String, Ticket>>, pub pair_tries: Mutex<VecDeque<i64>>,
    pub sessions: tokio::sync::Mutex<(i64, Vec<Value>)>, pub addrs: Mutex<Vec<SocketAddr>>, pub router: std::sync::OnceLock<axum::Router>,
    pub building: Mutex<HashMap<String, (String, Arc<tokio::sync::Notify>)>>, pub reindex: tokio::sync::Notify, pub shell: std::sync::OnceLock<Shell>,
    pub friends: Mutex<friends::Chats>, pub rooms: Mutex<friends::Rooms>, pub friend_wants: Mutex<HashMap<(String, String), tokio::sync::oneshot::Sender<Value>>>, pub desk: Mutex<desk::Desk>, pub link: Option<desk::Link>, pub listener: Mutex<Option<tokio::task::AbortHandle>>,
}
#[derive(Clone)]
pub struct App(pub Arc<Inner>);
impl std::ops::Deref for App { type Target = Inner; fn deref(&self) -> &Inner { &self.0 } }

pub fn secret() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("system randomness unavailable");
    hex::encode(b)
}

impl App {
    /// Commit first, then publish, under one lock so stream order equals durable order.
    pub fn event(&self, run: Option<&str>, kind: &str, data: Value) -> Result<i64, String> {
        let db = self.db.lock().unwrap();
        let (seq, ts) = db.event(run, kind, &data).map_err(|e| e.to_string())?;
        let _ = self.bus.send(Bus::Event { seq, run: run.map(Into::into), kind: kind.into(), data, ts });
        Ok(seq)
    }
    pub fn live(&self, cap: &'static str, run: Option<&str>, msg: Value) {
        let _ = self.bus.send(Bus::Live { cap, run: run.map(Into::into), msg });
    }
    pub fn set_run(&self, id: &str, state: &str, session: Option<&str>) {
        {
            let db = self.db.lock().unwrap();
            let _ = db.c.execute("UPDATE runs SET state=?2, session_id=COALESCE(?3,session_id) WHERE id=?1", rusqlite::params![id, state, session]);
        }
        let _ = self.event(Some(id), "run_state", json!({ "state": state, "sessionId": session }));
    }
    pub fn run_visible(&self, d: &Device, run: &str) -> bool {
        if d.is_host() { return true; }
        let db = self.db.lock().unwrap();
        db.run(run).is_some_and(|r| r.session_id.is_none_or(|s| !db.excluded(&s)))
    }
    pub fn may_see(&self, d: &Device, b: &Bus) -> bool {
        match b {
            Bus::Policy | Bus::Closed => true,
            Bus::Event { run: Some(r), .. } => d.can("chats.read") && self.run_visible(d, r),
            Bus::Event { kind, .. } if kind == "discussion" => d.can("discuss"),
            Bus::Event { kind, .. } if kind == "artifact" => d.can("files.download"),
            Bus::Event { kind, .. } if kind == "build" => d.can("dev.build"),
            Bus::Event { .. } => d.is_host(),
            Bus::Live { cap, run, msg } => d.can(cap) && (d.is_host() || msg["t"] != "desk" || !self.db.lock().unwrap().excluded(msg["session"].as_str().unwrap_or(""))) && run.as_ref().is_none_or(|r| self.run_visible(d, r))
                && (b.doc().is_none_or(|x| work::doc_access(self, d, x, false))),
        }
    }

    // --- shared drafts -------------------------------------------------------------------
    pub fn with_draft<T>(&self, id: &str, f: impl FnOnce(&mut Draft) -> T) -> Result<T, String> {
        if id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || "-_:".contains(c)) { return Err("bad draft id".into()); }
        let mut g = self.drafts.lock().unwrap();
        if !g.contains_key(id) {
            if g.len() >= 200 && let Some(k) = g.keys().next().cloned() { g.remove(&k); } // already stored, so it reloads when needed
            let doc = yrs::Doc::new();
            doc.get_or_insert_text("t");
            let mut contributors = HashSet::new();
            let row: Option<(Vec<u8>, String)> = self.db.lock().unwrap().c
                .query_row("SELECT state,contributors FROM docs WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).ok();
            if let Some((state, who)) = row {
                apply(&doc, &state)?;
                contributors = serde_json::from_str(&who).unwrap_or_default();
            }
            g.insert(id.into(), Draft { doc, contributors });
        }
        let d = g.get_mut(id).unwrap();
        let out = f(d);
        let state = full(&d.doc);
        self.db.lock().unwrap().c.execute("INSERT INTO docs VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET state=?2, contributors=?3",
            rusqlite::params![id, state, serde_json::to_string(&d.contributors).unwrap()]).map_err(|e| e.to_string())?;
        Ok(out)
    }
    /// Freeze and clear a draft in one step, so concurrent Sends produce one submission.
    pub fn take_draft(&self, id: &str, files_alone: bool) -> Result<(String, Vec<String>, Vec<String>), String> {
        if id.starts_with("file-") { return Err("That isn't a draft.".into()); }
        let (text, who, att, update) = self.with_draft(id, |d| {
            let t = d.doc.get_or_insert_text("t");
            let f = d.doc.get_or_insert_array("files");
            let mut txn = d.doc.transact_mut();
            let text = t.get_string(&txn);
            let att: Vec<String> = f.iter(&txn).map(|v| v.to_string(&txn)).collect();
            let n = f.len(&txn);
            if text.trim().is_empty() && !(files_alone && n > 0) { return (String::new(), vec![], vec![], vec![]); }
            f.remove_range(&mut txn, 0, n);
            let len = t.len(&txn);
            t.remove_range(&mut txn, 0, len);
            let u = txn.encode_update_v1();
            drop(txn);
            (text, d.contributors.drain().collect(), att, u)
        })?;
        if text.is_empty() { return Err("The draft is empty. It may have just been sent.".into()); }
        self.live("collab", None, json!({ "t": "doc", "doc": id, "update": b64(&update) }));
        Ok((text, who, att))
    }
}

pub fn b64(b: &[u8]) -> String { use base64::Engine; base64::engine::general_purpose::STANDARD.encode(b) }
pub fn full(d: &yrs::Doc) -> Vec<u8> { d.transact().encode_state_as_update_v1(&yrs::StateVector::default()) }
pub fn apply(d: &yrs::Doc, u: &[u8]) -> Result<(), String> {
    use yrs::updates::decoder::Decode;
    let u = yrs::Update::decode_v1(u).map_err(|_| "malformed draft update".to_string())?;
    d.transact_mut().apply_update(u).map_err(|_| "malformed draft update".to_string())
}

/// Plain HTTP is acceptable only on loopback or inside Tailscale's encrypted network.
pub fn allowed_listen(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_loopback() || (v.octets()[0] == 100 && (64..128).contains(&v.octets()[1])),
        IpAddr::V6(v) => v.is_loopback() || v.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

pub struct Running { pub app: App, pub host_token: String, pub addrs: Vec<SocketAddr>, pub task: tokio::task::JoinHandle<()> }

pub async fn serve(cfg: Config) -> Result<Running, String> {
    let e = |x: &dyn std::fmt::Display| x.to_string();
    std::fs::create_dir_all(&cfg.data).map_err(|x| e(&x))?;
    let mut listeners = vec![];
    for ip in &cfg.listen {
        if !allowed_listen(*ip) { return Err(format!("{ip} is not a loopback or Tailscale address, so Relay won't listen on it without encryption.")); }
        listeners.push(tokio::net::TcpListener::bind((*ip, cfg.port)).await.map_err(|x| format!("Can't listen on {ip}: {x}"))?);
    }
    let addrs: Vec<SocketAddr> = listeners.iter().filter_map(|l| l.local_addr().ok()).collect();
    store::apply_restore(&cfg.data)?;
    let db = Db::open(&cfg.data.join("relay.db")).map_err(|x| e(&x))?;
    let token_file = cfg.data.join("host.token");
    let saved = std::fs::read(&token_file).ok();
    let plain = saved.as_ref().and_then(|b| String::from_utf8(b.clone()).ok()).filter(|t| t.trim().len() == 64); // version 0.1 stored it unprotected
    let was_plain = plain.is_some();
    let host_token = match plain.or_else(|| store::unprotect(saved.as_deref()?)) {
        Some(t) if db.device_by_token(&files::hash_bytes(t.trim().as_bytes())).is_some_and(|d| d.is_host()) => {
            if was_plain { std::fs::write(&token_file, store::protect(t.trim())?).map_err(|x| e(&x))?; }
            t.trim().to_string()
        }
        _ => {
            let t = secret();
            db.c.execute("DELETE FROM devices WHERE role='host'", []).map_err(|x| e(&x))?;
            db.add_device(&Device { id: uuid::Uuid::new_v4().to_string(), name: "Host".into(), color: "#c2613f".into(), role: "host".into(),
                status: "active".into(), caps: vec![], verify: String::new(), created: now() }, &files::hash_bytes(t.as_bytes())).map_err(|x| e(&x))?;
            std::fs::write(&token_file, store::protect(&t)?).map_err(|x| e(&x))?;
            t
        }
    };
    let (worker, mut from) = Worker::new(cfg.node, cfg.worker);
    let app = App(Arc::new(Inner {
        db: Mutex::new(db), bus: broadcast::channel(2048).0, worker, data: cfg.data, asks: Default::default(), drafts: Default::default(),
        tickets: Default::default(), pair_tries: Default::default(), sessions: tokio::sync::Mutex::new((0, vec![])), addrs: Mutex::new(addrs.clone()), router: Default::default(),
        building: Default::default(), reindex: Default::default(), shell: Default::default(),
        friends: Default::default(), rooms: Default::default(), friend_wants: Default::default(), desk: Mutex::new(desk::Desk { key: secret(), ..Default::default() }), link: cfg.link, listener: Default::default(),
    }));
    if let Err(x) = desk::sync(&app) { eprintln!("{x}"); }
    let sweeper = app.clone();
    tokio::spawn(async move { loop { tokio::time::sleep(std::time::Duration::from_secs(10)).await; desk::sweep(&sweeper); } });
    tokio::spawn(store::index_loop(app.clone()));
    tokio::spawn(store::upkeep_loop(app.clone()));
    let a = app.clone();
    tokio::spawn(async move { while let Some(m) = from.recv().await { on_worker(&a, m); } });
    let router = api::router(app.clone(), &cfg.ui);
    let _ = app.router.set(router.clone());
    let task = tokio::spawn(async move {
        let mut set = tokio::task::JoinSet::new();
        for l in listeners {
            let r = router.clone();
            set.spawn(async move { let _ = axum::serve(l, r.into_make_service_with_connect_info::<SocketAddr>()).await; });
        }
        while set.join_next().await.is_some() {}
    });
    Ok(Running { app, host_token, addrs, task })
}

impl App {
    pub fn has_network(&self) -> bool { self.addrs.lock().unwrap().iter().any(|a| !a.ip().is_loopback()) }
    /// Start listening on Tailscale while running, so signing in late never needs a restart.
    pub async fn join_network(&self, ip: IpAddr) -> Result<(), String> {
        if self.has_network() { return Ok(()); }
        if !allowed_listen(ip) || ip.is_loopback() { return Err("That isn't a Tailscale address.".into()); }
        let port = self.addrs.lock().unwrap()[0].port();
        let l = tokio::net::TcpListener::bind((ip, port)).await.map_err(|x| format!("Can't listen on {ip}: {x}"))?;
        self.addrs.lock().unwrap().push(SocketAddr::new(ip, port));
        let r = self.router.get().cloned().ok_or("Relay is still starting.")?;
        let t = tokio::spawn(async move { let _ = axum::serve(l, r.into_make_service_with_connect_info::<SocketAddr>()).await; });
        *self.listener.lock().unwrap() = Some(t.abort_handle());
        Ok(())
    }
    /// Stop sharing at once. New requests are refused and open connections are closed; work on this PC carries on.
    pub fn leave_network(&self) {
        self.addrs.lock().unwrap().retain(|a| a.ip().is_loopback());
        if let Some(t) = self.listener.lock().unwrap().take() { t.abort(); }
        let _ = self.bus.send(Bus::Closed);
    }
}

fn on_worker(app: &App, m: FromWorker) {
    let v = match m {
        FromWorker::Exited => {
            app.asks.lock().unwrap().clear();
            let live: Vec<String> = app.db.lock().unwrap().runs().unwrap_or_default().into_iter()
                .filter(|r| ["starting", "running", "idle", "waiting"].contains(&r.state.as_str())).map(|r| r.id).collect();
            for r in live { app.set_run(&r, "interrupted", None); }
            return;
        }
        FromWorker::Event(v) => v,
    };
    let (Some(run), Some(kind)) = (v["runId"].as_str(), v["kind"].as_str()) else { return };
    let mut data = v.clone();
    if let Some(o) = data.as_object_mut() { for k in ["t", "runId", "kind"] { o.remove(k); } }
    match kind {
        "delta" => return app.live("chats.read", Some(run), json!({ "t": "delta", "run": run, "text": v["text"] })),
        "request" => {
            let Some(id) = v["requestId"].as_str() else { return };
            app.asks.lock().unwrap().insert(id.into(), Ask { run: run.into(), question: v["question"] == true });
        }
        "request_cancelled" => {
            // Absent means a participant already decided it.
            if app.asks.lock().unwrap().remove(v["requestId"].as_str().unwrap_or("")).is_none() { return; }
        }
        _ => {}
    }
    let _ = app.event(Some(run), kind, data);
    match kind {
        "init" => app.set_run(run, "running", v["sessionId"].as_str()),
        "request" => app.set_run(run, "waiting", None),
        "turn_end" => app.set_run(run, "idle", None),
        "closed" => app.set_run(run, "ended", None),
        "failed" => app.set_run(run, "error", None),
        _ => {}
    }
    if ["closed", "failed"].contains(&kind) { app.asks.lock().unwrap().retain(|_, a| a.run != run); }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Needs a real Tailscale address: set RELAY_TEST_IP. Skipped otherwise.
    #[tokio::test] async fn sharing_stops_at_once_and_starts_again() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let Some(ip) = std::env::var("RELAY_TEST_IP").ok().and_then(|x| x.parse::<IpAddr>().ok()) else { return };
        let dir = std::env::temp_dir().join(format!("relay-share-{}", uuid::Uuid::new_v4().simple()));
        let r = serve(Config { data: dir.clone(), ui: dir.clone(), node: "node".into(), worker: "none".into(), port: 0, listen: vec![IpAddr::from([127, 0, 0, 1])], link: None }).await.unwrap();
        let at = SocketAddr::new(ip, r.addrs[0].port());
        assert!(tokio::net::TcpStream::connect(at).await.is_err(), "closed before sharing");
        for _ in 0..2 {
            r.app.join_network(ip).await.unwrap();
            let mut kept = tokio::net::TcpStream::connect(at).await.unwrap();
            let ask = b"GET /api/health HTTP/1.1\r\nhost: x\r\n\r\n";
            let mut b = [0u8; 2048];
            kept.write_all(ask).await.unwrap();
            let n = kept.read(&mut b).await.unwrap();
            assert!(String::from_utf8_lossy(&b[..n]).starts_with("HTTP/1.1 200"));
            r.app.leave_network();
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            let _ = kept.write_all(ask).await;
            let n = kept.read(&mut b).await.unwrap_or(0); // cut off, or refused
            assert!(n == 0 || String::from_utf8_lossy(&b[..n]).starts_with("HTTP/1.1 503"), "a connection left open gets nothing");
            assert!(tokio::net::TcpStream::connect(at).await.is_err(), "nobody new gets in");
            assert!(tokio::net::TcpStream::connect(r.addrs[0]).await.is_ok(), "this PC still works");
        }
    }
}
