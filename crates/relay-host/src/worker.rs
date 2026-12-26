//! Supervises the Agent SDK worker over a private pipe. Started on demand.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

type Replies = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
pub enum FromWorker { Event(Value), Exited }

pub struct Worker {
    pub node: PathBuf, pub script: PathBuf,
    tx: tokio::sync::Mutex<Option<mpsc::Sender<String>>>,
    replies: Replies, next: AtomicU64, up: mpsc::UnboundedSender<FromWorker>,
}

impl Worker {
    pub fn new(node: PathBuf, script: PathBuf) -> (Self, mpsc::UnboundedReceiver<FromWorker>) {
        let (up, rx) = mpsc::unbounded_channel();
        (Self { node, script, tx: Default::default(), replies: Default::default(), next: AtomicU64::new(1), up }, rx)
    }
    fn spawn(&self) -> Result<mpsc::Sender<String>, String> {
        let mut c = Command::new(&self.node);
        c.arg(&self.script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)] c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = c.spawn().map_err(|_| "The Claude worker couldn't start. Check that Node.js is installed.".to_string())?;
        let mut stdin = child.stdin.take().ok_or("worker pipe unavailable")?;
        let stdout = child.stdout.take().ok_or("worker pipe unavailable")?;
        let (tx, mut rx) = mpsc::channel::<String>(256);
        let (replies, up) = (self.replies.clone(), self.up.clone());
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(l)) => {
                            let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
                            match v["t"].as_str() {
                                Some("reply") => if let Some(s) = v["id"].as_u64().and_then(|i| replies.lock().unwrap().remove(&i)) {
                                    let _ = s.send(if v["ok"] == true { Ok(v["data"].clone()) } else { Err(v["error"].as_str().unwrap_or("worker error").into()) });
                                },
                                Some("event") => { let _ = up.send(FromWorker::Event(v)); }
                                _ => {}
                            }
                        }
                        _ => break,
                    },
                    m = rx.recv() => match m {
                        Some(m) => if stdin.write_all(m.as_bytes()).await.is_err() { break },
                        None => break,
                    }
                }
            }
            drop(stdin);
            let _ = tokio::time::timeout(Duration::from_secs(3), child.wait()).await;
            let _ = child.kill().await;
            for (_, s) in replies.lock().unwrap().drain() { let _ = s.send(Err("The Claude worker stopped.".into())); }
            let _ = up.send(FromWorker::Exited);
        });
        Ok(tx)
    }
    pub async fn call(&self, op: &str, mut args: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        args["id"] = json!(id);
        args["op"] = json!(op);
        let (s, r) = oneshot::channel();
        {
            let mut g = self.tx.lock().await;
            if g.as_ref().is_none_or(|t| t.is_closed()) { *g = Some(self.spawn()?); }
            self.replies.lock().unwrap().insert(id, s);
            if g.as_ref().unwrap().send(args.to_string() + "\n").await.is_err() {
                self.replies.lock().unwrap().remove(&id);
                return Err("The Claude worker stopped.".into());
            }
        }
        match tokio::time::timeout(Duration::from_secs(60), r).await {
            Ok(Ok(v)) => v,
            Ok(Err(_)) => Err("The Claude worker stopped.".into()),
            Err(_) => { self.replies.lock().unwrap().remove(&id); Err("The Claude worker didn't respond in time.".into()) }
        }
    }
}
