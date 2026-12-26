#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Desktop shell. The window loads the local host's page over loopback and has no IPC access.
use relay_host::{Config, allowed_listen, serve};
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

const PORT: u16 = 47820;

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.unminimize(); let _ = w.set_focus(); }
}

/// The Claude engine the user already installed. Relay doesn't redistribute it.
fn find_claude() -> Option<PathBuf> {
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    [env("USERPROFILE").map(|p| p.join(".local/bin/claude.exe")),
     env("APPDATA").map(|p| p.join("npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"))]
        .into_iter().flatten().find(|p| p.is_file())
}

fn tailscale(file: &str) -> PathBuf { PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_default()).join("Tailscale").join(file) }
fn tailscale_status() -> Value {
    quiet(&tailscale("tailscale.exe"), &["status", "--json", "--peers=false"]).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}
fn tailscale_ip() -> Option<IpAddr> {
    if tailscale_status()["BackendState"] != "Running" { return None; }
    let ip = quiet(&tailscale("tailscale.exe"), &["ip", "-4"])?.lines().next()?.trim().parse().ok()?;
    allowed_listen(ip).then_some(ip)
}
/// Start Tailscale's own app. It stays a single copy if it's already open.
fn open_tailscale() -> Result<(), String> {
    std::process::Command::new(tailscale("tailscale-ipn.exe")).spawn().map(|_| ()).map_err(|e| format!("Tailscale couldn't be opened: {e}"))
}
/// Ask Tailscale for its sign-in page and open it. The person signs in there; Relay never sees it.
fn sign_in(app: &AppHandle) -> Result<Value, String> {
    open_tailscale()?;
    std::thread::spawn(|| quiet(&tailscale("tailscale.exe"), &["up", "--timeout=300s"]));
    for _ in 0..24 {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let s = tailscale_status();
        if s["BackendState"] == "Running" { return Ok(json!({ "ready": true })); }
        if let Some(u) = s["AuthURL"].as_str().filter(|u| u.starts_with("https://login.tailscale.com/")) {
            return app.opener().open_url(u, None::<&str>).map(|_| json!({ "opened": true })).map_err(|e| e.to_string());
        }
    }
    Err("Tailscale is open, but it didn't offer a sign-in page. Right-click its icon near the clock and choose Log in.".into())
}
/// Download Tailscale's installer from Tailscale, check who signed it, then open it. Windows asks before it changes anything.
const INSTALL: &str = r#"$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol='Tls12'
$d=Join-Path $env:TEMP ('relay-'+[guid]::NewGuid()); New-Item -ItemType Directory $d | Out-Null; $f=Join-Path $d 'tailscale-setup.exe'
Invoke-WebRequest 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe' -OutFile $f -UseBasicParsing
$s=Get-AuthenticodeSignature $f
if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Tailscale Inc') { Remove-Item $d -Recurse; exit 3 }
Start-Process $f"#;
fn install_tailscale() -> Result<Value, String> {
    let ps = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default()).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    quiet(&ps, &["-NoProfile", "-NonInteractive", "-Command", INSTALL]).map(|_| Value::Null)
        .ok_or("The Tailscale installer couldn't be downloaded or checked. Get it from tailscale.com/download instead.".into())
}
/// An update that's downloaded, checked against Relay's signing key and waiting for a restart.
static READY: std::sync::Mutex<Option<(Update, Vec<u8>)>> = std::sync::Mutex::new(None);
fn fetch_update(app: &AppHandle) -> Result<Option<String>, String> {
    let e = |x: tauri_plugin_updater::Error| format!("Updates couldn't be checked: {x}");
    let Some(u) = tauri::async_runtime::block_on(app.updater().map_err(e)?.check()).map_err(e)? else { return Ok(None) };
    let v = u.version.clone();
    if READY.lock().unwrap().as_ref().is_some_and(|(r, _)| r.version == v) { return Ok(Some(v)); }
    let bytes = tauri::async_runtime::block_on(u.download(|_, _| {}, || {})).map_err(e)?;
    *READY.lock().unwrap() = Some((u, bytes));
    Ok(Some(v))
}
fn watch_updates(app: AppHandle, host: relay_host::App) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        if let Ok(Some(v)) = fetch_update(&app) { host.desk.lock().unwrap().update = v; }
        std::thread::sleep(std::time::Duration::from_secs(4 * 3600));
    });
}
static HOST: std::sync::OnceLock<relay_host::App> = std::sync::OnceLock::new();
static TRAY: std::sync::OnceLock<CheckMenuItem<tauri::Wry>> = std::sync::OnceLock::new();
fn join_now(host: &relay_host::App, flag: &Path) -> bool {
    let Some(ip) = tailscale_ip() else { return false };
    if let Err(e) = tauri::async_runtime::block_on(host.join_network(ip)) { eprintln!("{e}"); }
    if !flag.exists() { host.leave_network(); } // turned off meanwhile
    true
}
/// Start or stop sharing right away. Neither needs a restart, and chats keep running.
fn set_sharing(flag: PathBuf, on: bool) -> Result<(), String> {
    let e = |x: std::io::Error| format!("Couldn't change sharing: {x}");
    if on {
        std::fs::write(&flag, "").map_err(e)?;
        if let Some(h) = HOST.get().cloned() { std::thread::spawn(move || join_now(&h, &flag)); }
    } else {
        if flag.exists() { std::fs::remove_file(&flag).map_err(e)?; }
        if let Some(h) = HOST.get() { h.leave_network(); }
    }
    if let Some(t) = TRAY.get() { let _ = t.set_checked(on); }
    Ok(())
}
/// Keep trying until Tailscale is ready, so friends can connect however late it starts.
fn watch_network(app: relay_host::App, flag: PathBuf) {
    std::thread::spawn(move || for n in 0u32.. {
        if flag.exists() && !app.has_network() {
            if !join_now(&app, &flag) && n == 0 { let _ = open_tailscale(); }
        }
        std::thread::sleep(std::time::Duration::from_secs(if n < 60 { 4 } else { 20 }));
    });
}

fn quiet(exe: &Path, args: &[&str]) -> Option<String> {
    let mut c = std::process::Command::new(exe);
    c.args(args);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    let o = c.output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).trim().to_string())
}
fn download_dir(app: &AppHandle, data: &Path) -> PathBuf {
    std::fs::read_to_string(data.join("downloads.path")).ok().map(PathBuf::from).filter(|p| p.is_dir())
        .or_else(|| app.path().download_dir().ok()).unwrap_or_else(|| data.to_path_buf())
}
/// Never overwrite: the second copy of a name gets a number.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let p = Path::new(name);
    let (stem, ext) = (p.file_stem().unwrap_or_default().to_string_lossy(), p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
    (0..).map(|n| dir.join(if n == 0 { name.to_string() } else { format!("{stem} ({n}){ext}") })).find(|p| !p.exists()).unwrap()
}
/// The few desktop controls Relay's own page can use, and only with this PC's host credential.
fn control(app: &AppHandle, data: &Path, action: &str, a: Value) -> Result<Value, String> {
    let s = |e: &dyn std::fmt::Display| e.to_string();
    match action {
        "status" => {
            let claude = find_claude();
            Ok(json!({ "autostart": app.autolaunch().is_enabled().unwrap_or(false), "network": data.join("tailscale.enabled").exists(),
                "tailscale": if !tailscale("tailscale.exe").is_file() { "missing" } else if tailscale_status()["BackendState"] == "Running" { "ready" } else { "signed-out" },
                "claude": claude.as_ref().and_then(|p| quiet(p, &["--version"])), "claudeFound": claude.is_some(), "downloads": download_dir(app, data), "user": std::env::var("USERNAME").unwrap_or_default() }))
        }
        "autostart" => {
            let l = app.autolaunch();
            if a["on"] == true { l.enable() } else { l.disable() }.map_err(|e| s(&e))?;
            Ok(json!({ "autostart": l.is_enabled().unwrap_or(false) }))
        }
        "network" => set_sharing(data.join("tailscale.enabled"), a["on"] == true).map(|_| Value::Null),
        "restart" => {
            let app = app.clone();
            std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(600)); app.restart(); });
            Ok(Value::Null)
        }
        "update" => Ok(json!({ "ready": READY.lock().unwrap().as_ref().map(|(u, _)| u.version.clone()) })),
        "checkUpdate" => fetch_update(app).map(|v| json!({ "ready": v })),
        "installUpdate" => {
            let (u, bytes) = READY.lock().unwrap().take().ok_or("There's no update waiting.")?;
            u.install(bytes).map(|_| Value::Null).map_err(|e| format!("The update couldn't be installed: {e}")) // Relay closes and opens again
        }
        "openTailscale" => open_tailscale().map(|_| Value::Null),
        "signInTailscale" => sign_in(app),
        "installTailscale" => install_tailscale(),
        "shareTailscale" => app.opener().open_url("https://login.tailscale.com/admin/machines", None::<&str>).map(|_| Value::Null).map_err(|e| s(&e)),
        "pickFolder" => {
            let mut d = app.dialog().file().set_title(if a["for"] == "downloads" { "Choose where downloads go" } else { "Choose a project folder to share" });
            if let Some(w) = app.get_webview_window("main") { d = d.set_parent(&w); }
            Ok(json!({ "path": d.blocking_pick_folder().and_then(|p| p.into_path().ok()) }))
        }
        "downloads" => {
            let p = PathBuf::from(a["path"].as_str().unwrap_or("").trim().trim_matches('"'));
            if !p.is_absolute() || !p.is_dir() { return Err("Enter the full path of an existing folder.".into()); }
            std::fs::write(data.join("downloads.path"), p.to_string_lossy().as_bytes()).map_err(|e| s(&e))?;
            Ok(json!({ "downloads": p }))
        }
        "openDownloads" => app.opener().open_path(download_dir(app, data).to_string_lossy(), None::<&str>).map(|_| Value::Null).map_err(|e| s(&e)),
        "notify" => {
            // Event names only. Message text never reaches the lock screen.
            let t = match a["kind"].as_str() { Some("decision") => "Claude needs a decision.", Some("done") => "Claude finished its turn.", Some("message") => "New message in Discussion.",
                Some("build") => "A build finished.", Some("join") => "Someone wants to join.", _ => return Err("Unknown notification.".into()) };
            app.notification().builder().title("Claude Relay").body(t).show().map(|_| Value::Null).map_err(|e| s(&e))
        }
        _ => Err("Unknown action.".into()),
    }
}

/// Strip the verbatim prefix, which Node doesn't accept for script paths.
fn plain(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--tray"])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let h = app.handle().clone();
            let res = plain(&app.path().resource_dir()?);
            let data = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let net_flag = data.join("tailscale.enabled");
            let listen = vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]; // Tailscale is added by watch_network, so it can be dropped again
            if let Some(c) = find_claude() { unsafe { std::env::set_var("RELAY_CLAUDE_PATH", c) } } // before any thread reads it
            let bundled = res.join("worker/node.exe");
            let cfg = Config { data: data.join("host"), ui: res.join("ui"), node: if bundled.is_file() { bundled } else { "node".into() },
                worker: res.join("worker/worker.mjs"), port: PORT, listen,
                link: std::env::var_os("USERPROFILE").map(std::path::PathBuf::from).map(|h| relay_host::desk::Link { file: h.join(".clauderelay/link.json"),
                    skills: std::env::var_os("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from).unwrap_or_else(|| h.join(".claude")).join("skills") }) };
            let run = match tauri::async_runtime::block_on(serve(cfg)) {
                Ok(r) => r,
                Err(e) => {
                    app.dialog().message(format!("Claude Relay couldn't start.\n\n{e}")).title("Claude Relay").kind(MessageDialogKind::Error).blocking_show();
                    std::process::exit(1);
                }
            };
            watch_updates(h.clone(), run.app.clone());
            let _ = HOST.set(run.app.clone());
            watch_network(run.app.clone(), net_flag.clone());
            let (sh, sd) = (h.clone(), data.clone());
            let _ = run.app.shell.set(std::sync::Arc::new(move |act: &str, args: Value| control(&sh, &sd, act, args)));
            let (dh, dd) = (h.clone(), data.clone());
            let origin = format!("http://127.0.0.1:{PORT}");
            let opener = h.clone();
            let o = origin.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(format!("{origin}/#host={}", run.host_token).parse()?))
                .title("Claude Relay").inner_size(1280.0, 820.0).min_inner_size(420.0, 480.0)
                .visible(!std::env::args().any(|a| a == "--tray"))
                .disable_drag_drop_handler() // so files can be dropped on the page itself
                // Only this app's own page, or a one-time download link from a joined host, may load.
                .on_navigation(move |u| u.origin().ascii_serialization() == o || u.path().starts_with("/dl/"))
                .on_download(move |_, e| {
                    if let DownloadEvent::Requested { destination, .. } = e {
                        let name = destination.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or("download".into());
                        *destination = free_name(&download_dir(&dh, &dd), &name);
                    }
                    true
                })
                .on_new_window(move |u, _| {
                    if matches!(u.scheme(), "http" | "https") { let _ = opener.opener().open_url(u.as_str(), None::<&str>); }
                    NewWindowResponse::Deny
                })
                .build()?;

            let open = MenuItem::with_id(app, "open", "Open Claude Relay", true, None::<&str>)?;
            let net = CheckMenuItem::with_id(app, "net", "Share my Claude", true, net_flag.exists(), None::<&str>)?;
            let _ = TRAY.set(net.clone());
            let auto = CheckMenuItem::with_id(app, "auto", "Start with Windows", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Exit and stop hosting", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &net, &auto, &quit])?;
            TrayIconBuilder::with_id("tray").icon(app.default_window_icon().cloned().ok_or("missing icon")?).tooltip("Claude Relay")
                .menu(&menu).show_menu_on_left_click(false)
                .on_tray_icon_event(|t, e| if let TrayIconEvent::Click { button: MouseButton::Left, .. } = e { show(t.app_handle()) })
                .on_menu_event(move |app, e| match e.id().as_ref() {
                    "open" => show(app),
                    "quit" => app.exit(0),
                    "auto" => {
                        let a = app.autolaunch();
                        let _ = if a.is_enabled().unwrap_or(false) { a.disable() } else { a.enable() };
                        let _ = auto.set_checked(a.is_enabled().unwrap_or(false));
                    }
                    "net" => {
                        let on = !net_flag.exists();
                        let app = app.clone();
                        let (flag, item) = (net_flag.clone(), net.clone());
                        let text = if on { "Devices on your Tailscale network will be able to reach Relay and ask to join. Each one still needs your invitation and approval." }
                            else { "Friends will be disconnected. They can come back when you share again." };
                        app.dialog().message(text).title("Claude Relay").buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).show({
                            move |ok| {
                                if !ok { let _ = item.set_checked(!on); return; }
                                if set_sharing(flag.clone(), on).is_err() { let _ = item.set_checked(!on); }
                            }
                        });
                    }
                    _ => {}
                }).build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| if let WindowEvent::CloseRequested { api, .. } = e { api.prevent_close(); let _ = w.hide(); })
        .run(tauri::generate_context!())
        .expect("Claude Relay failed to run");
}
