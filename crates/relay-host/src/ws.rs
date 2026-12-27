//! Live connection: authenticated first frame, durable replay, then filtered live events.
use crate::{App, Bus, api, work::doc_access, apply, b64, db::Device, full};
use axum::extract::ws::{Message, WebSocket};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::broadcast::error::RecvError;
use yrs::{ReadTxn, Text, Transact};

fn event(seq: i64, run: &Option<String>, kind: &str, data: &Value, ts: i64) -> Value {
    json!({ "t": "event", "seq": seq, "run": run, "kind": kind, "data": data, "ts": ts })
}

pub async fn run(app: App, sock: WebSocket, remote: bool) {
    let (mut tx, mut rx) = sock.split();
    macro_rules! send { ($v:expr) => {
        // A stalled client is dropped here; it reconnects and replays from its last position.
        match tokio::time::timeout(Duration::from_secs(10), tx.send(Message::Text($v.to_string().into()))).await { Ok(Ok(())) => {}, _ => return }
    }; }
    let hello = match tokio::time::timeout(Duration::from_secs(5), rx.next()).await {
        Ok(Some(Ok(Message::Text(t)))) => serde_json::from_str::<Value>(&t).unwrap_or_default(),
        _ => return,
    };
    let Some(dev) = hello["token"].as_str().and_then(|t| api::device(&app, t)).filter(|d| d.active() && (d.is_host() || !d.caps.iter().any(|c| c == crate::friends::SHOW))) else {
        send!(json!({ "t": "denied" })); return;
    };
    let conn = uuid::Uuid::new_v4().to_string();
    let mut bus = app.bus.subscribe(); // before replay, so nothing falls between the two
    if remote && !app.has_network() { return; } // sharing stopped while this was connecting
    let mut last = hello["since"].as_i64().unwrap_or(0);
    let newest: i64 = app.db.lock().unwrap().c.query_row("SELECT COALESCE(max(seq),0) FROM events", [], |r| r.get(0)).unwrap_or(0);
    if last > newest { last = 0; } // the host was restored to an earlier point
    if last == 0 { last = (newest - 3000).max(0); } // older session events are fetched when that session is opened
    send!(json!({ "t": "hello", "device": dev, "conn": conn, "newest": newest, "protocol": crate::PROTOCOL }));
    loop {
        let page = app.db.lock().unwrap().events_since(last, 500).unwrap_or_default();
        if page.is_empty() { break; }
        for (seq, run, kind, data, ts) in page {
            last = seq;
            let b = Bus::Event { seq, run: run.clone(), kind: kind.clone(), data: data.clone(), ts };
            if app.may_see(&dev, &b) { send!(event(seq, &run, &kind, &data, ts)); }
        }
    }
    let pending: Vec<String> = app.asks.lock().unwrap().keys().cloned().collect();
    send!(json!({ "t": "ready", "seq": last, "pending": pending }));

    let mut ping = tokio::time::interval(Duration::from_secs(20));
    let mut heard = tokio::time::Instant::now();
    let (mut window, mut burst) = (tokio::time::Instant::now(), 0);
    let left = scopeguard(app.clone(), conn.clone());
    loop {
        tokio::select! {
            b = bus.recv() => {
                let b = match b { Ok(b) => b, Err(RecvError::Lagged(_)) => { send!(json!({ "t": "resync" })); return }, Err(_) => return };
                // Authority is re-read for every delivery, never cached for the life of a socket.
                let Some(d) = app.db.lock().unwrap().device(&dev.id).filter(Device::active) else { send!(json!({ "t": "revoked" })); return };
                if !app.may_see(&d, &b) { continue; }
                match &b {
                    Bus::Event { seq, run, kind, data, ts } => { if *seq > last { last = *seq; send!(event(*seq, run, kind, data, *ts)); } }
                    Bus::Live { msg, .. } => send!(msg),
                    Bus::Closed => if remote { send!(json!({ "t": "closed" })); return },
                    Bus::Policy => send!(json!({ "t": "policy", "device": d })),
                }
            }
            _ = ping.tick() => {
                if heard.elapsed() > Duration::from_secs(60) { return; }
                if tx.send(Message::Ping(Default::default())).await.is_err() { return; }
            }
            m = rx.next() => {
                let Some(Ok(m)) = m else { return };
                heard = tokio::time::Instant::now();
                let Message::Text(t) = m else { continue };
                if t.len() > 3_500_000 { return; }
                let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                let Some(d) = app.db.lock().unwrap().device(&dev.id).filter(Device::active) else { send!(json!({ "t": "revoked" })); return };
                match v["t"].as_str() {
                    Some("presence") if t.len() < 4096 && d.can("collab") => {
                        // Pointers are disposable: past forty a second, drop them.
                        if window.elapsed() > Duration::from_secs(1) { window = tokio::time::Instant::now(); burst = 0; }
                        burst += 1;
                        if burst > 40 && !v["state"].is_null() { continue; }
                        *left.1.lock().unwrap() = true;
                        {
                            let mut g = app.desk.lock().unwrap();
                            if v["state"].is_null() { g.people.remove(&conn); } else { g.people.insert(conn.clone(), json!({ "device": d.id, "name": d.name, "color": d.color, "state": v["state"] })); }
                        }
                        app.live("collab", None, json!({ "t": "presence", "conn": conn, "device": d.id, "name": d.name, "color": d.color, "state": v["state"] }));
                    }
                    Some("doc_open") => {
                        let id = v["doc"].as_str().unwrap_or("");
                        if !doc_access(&app, &d, id, false) { continue; }
                        if let Ok(u) = app.with_draft(id, |x| full(&x.doc)) { send!(json!({ "t": "doc", "doc": id, "update": b64(&u), "initial": true })); }
                    }
                    Some("doc") => {
                        let id = v["doc"].as_str().unwrap_or("");
                        if !doc_access(&app, &d, id, true) { continue; }
                        let (cap, max) = if id.starts_with("file-") { ("files.read", 2_000_000) } else { ("collab", 200_000) };
                        let Ok(u) = base64::engine::general_purpose::STANDARD.decode(v["update"].as_str().unwrap_or("")) else { continue };
                        let ok = app.with_draft(id, |x| {
                            // Validate on a copy, so an oversized or malformed update never lands.
                            let trial = yrs::Doc::new();
                            let t = trial.get_or_insert_text("t");
                            if apply(&trial, &full(&x.doc)).is_err() || apply(&trial, &u).is_err() || t.len(&trial.transact()) > max { return false; }
                            let before = x.doc.transact().state_vector();
                            let changed = apply(&x.doc, &u).is_ok();
                            if changed && x.doc.transact().state_vector() != before { x.contributors.insert(d.name.clone()); }
                            changed
                        });
                        if ok == Ok(true) { app.live(cap, None, json!({ "t": "doc", "doc": id, "update": v["update"], "conn": conn })); }
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Announces departure however the connection ends.
struct Leave(App, std::sync::Mutex<bool>, String);
impl Drop for Leave {
    fn drop(&mut self) {
        self.0.desk.lock().unwrap().people.remove(&self.2);
        if *self.1.lock().unwrap() { self.0.live("collab", None, json!({ "t": "presence", "conn": self.2, "state": null })); }
    }
}
fn scopeguard(app: App, conn: String) -> Leave { Leave(app, std::sync::Mutex::new(false), conn) }
