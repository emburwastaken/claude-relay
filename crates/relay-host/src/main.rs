use relay_host::{Config, serve};
use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;

#[tokio::main]
async fn main() {
    let mut cfg = Config { data: ".relay-data".into(), ui: "apps/desktop/dist".into(), node: "node".into(),
        worker: "packages/agent-worker/dist/main.js".into(), port: 47820, listen: vec![IpAddr::V4(Ipv4Addr::LOCALHOST)], link: None };
    let mut token_out: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let Some(v) = args.next() else { eprintln!("{a} needs a value"); std::process::exit(2) };
        match a.as_str() {
            "--data" => cfg.data = PathBuf::from(v), "--ui" => cfg.ui = PathBuf::from(v), "--node" => cfg.node = PathBuf::from(v),
            "--worker" => cfg.worker = PathBuf::from(v),
            "--port" => cfg.port = v.parse().unwrap_or_else(|_| { eprintln!("bad port"); std::process::exit(2) }),
            "--listen" => match v.parse() { Ok(ip) => cfg.listen.push(ip), Err(_) => { eprintln!("bad address"); std::process::exit(2) } },
            "--link" => { let p = PathBuf::from(v); cfg.link = Some(relay_host::desk::Link { file: p.join("link.json"), skills: p.join("skills") }) } // tests: where the Claude app mod goes
            "--token-out" => token_out = Some(PathBuf::from(v)), // development and tests only: writes the host credential unprotected
            _ => { eprintln!("unknown option {a}"); std::process::exit(2) }
        }
    }
    match serve(cfg).await {
        Ok(r) => {
            if let Some(p) = &token_out && let Err(e) = std::fs::write(p, &r.host_token) { eprintln!("{e}"); std::process::exit(1) }
            // The token itself is never printed; only its location is.
            println!("{}", serde_json::json!({ "ready": true, "addrs": r.addrs, "hostTokenFile": token_out }));
            tokio::select! { _ = r.task => {}, _ = tokio::signal::ctrl_c() => {} }
        }
        Err(e) => { eprintln!("{e}"); std::process::exit(1) }
    }
}
