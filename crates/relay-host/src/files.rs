//! Path containment, revision-checked saves and immutable artifact snapshots.
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const MAX_TEXT: u64 = 1024 * 1024;

/// Files that configure what an agent or tool executes. Guests cannot write them.
const PROTECTED: &[&str] = &[".git", ".claude", ".mcp.json", "claude.md", "claude.local.md", ".vscode", ".husky", ".githooks"];

fn bad_component(c: &str) -> bool {
    if c.is_empty() || c == "." || c == ".." || c.len() > 255 { return true; }
    if c.ends_with('.') || c.ends_with(' ') { return true; }
    if c.chars().any(|ch| ch.is_control() || "<>:\"|?*".contains(ch)) { return true; }
    let stem = c.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || (stem.chars().count() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().last().is_some_and(|d| d.is_ascii_digit() || "¹²³".contains(d)))
}

/// Resolve a client path inside a shared root, following links before the containment check.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|_| "This shared folder is unavailable.".to_string())?;
    let mut p = root.clone();
    if !rel.is_empty() {
        for c in rel.split(['/', '\\']) {
            if bad_component(c) { return Err("That path isn't allowed.".into()); }
            p.push(c);
        }
    }
    let real = if p.exists() || p.symlink_metadata().is_ok() {
        p.canonicalize().map_err(|_| "That file is unavailable.".to_string())?
    } else {
        let parent = p.parent().ok_or("That path isn't allowed.")?;
        let name = p.file_name().ok_or("That path isn't allowed.")?.to_owned();
        parent.canonicalize().map_err(|_| "That folder doesn't exist.".to_string())?.join(name)
    };
    if !real.starts_with(&root) { return Err("That path is outside the shared folder.".into()); }
    Ok(real)
}

fn components_below(root: &Path, real: &Path) -> Vec<String> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    real.strip_prefix(&root).map(|r| {
        r.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect()
    }).unwrap_or_default()
}

pub fn is_protected(root: &Path, real: &Path) -> bool {
    components_below(root, real).iter().any(|c| PROTECTED.contains(&c.as_str()))
}

/// Likely credential files, kept out of guest discovery. A name filter, not a guarantee.
pub fn is_secret(root: &Path, real: &Path) -> bool {
    components_below(root, real).iter().any(|c| {
        c == ".env" || c.starts_with(".env.") || c == ".credentials.json" || c == ".npmrc" || c == ".netrc"
            || c == ".ssh" || c == ".aws" || c.starts_with("id_rsa") || c.starts_with("id_ed25519")
            || c.ends_with(".pem") || c.ends_with(".pfx") || c.ends_with(".key")
    })
}

pub fn hash_bytes(b: &[u8]) -> String { hex::encode(Sha256::digest(b)) }

pub enum Save { Ok(String), Conflict(Option<String>) }

/// Save only when the file still matches the revision the editor started from.
pub fn save(path: &Path, content: &[u8], base: Option<&str>) -> Result<Save, String> {
    let current = match fs::read(path) {
        Ok(b) => Some(hash_bytes(&b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    if current.as_deref() != base { return Ok(Save::Conflict(current)); }
    let dir = path.parent().ok_or("That path isn't allowed.")?;
    let tmp = dir.join(format!(".relay-{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut f = File::create_new(&tmp)?;
        f.write_all(content)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if let Err(e) = result { let _ = fs::remove_file(&tmp); return Err(e.to_string()); }
    Ok(Save::Ok(hash_bytes(content)))
}

/// Copy a file into content-addressed storage, refusing a source that changes mid-copy.
pub fn snapshot(src: &Path, store: &Path) -> Result<(String, u64), String> {
    let io = |e: std::io::Error| e.to_string();
    fs::create_dir_all(store).map_err(io)?;
    let mut f = File::open(src).map_err(io)?;
    let before = f.metadata().map_err(io)?;
    if !before.is_file() { return Err("Only files can be published.".into()); }
    let tmp = store.join(format!("{}.partial", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut o = File::create_new(&tmp).map_err(io)?;
        let (mut h, mut n, mut buf) = (Sha256::new(), 0u64, vec![0u8; 256 * 1024]);
        loop {
            let r = f.read(&mut buf).map_err(io)?;
            if r == 0 { break; }
            h.update(&buf[..r]);
            o.write_all(&buf[..r]).map_err(io)?;
            n += r as u64;
        }
        o.sync_all().map_err(io)?;
        let after = fs::metadata(src).map_err(io)?;
        if n != before.len() || after.len() != before.len() || after.modified().ok() != before.modified().ok() {
            return Err("The file changed while it was being captured. Try again.".to_string());
        }
        drop(o);
        let sha = hex::encode(h.finalize());
        let dest = store.join(&sha);
        if !dest.exists() { fs::rename(&tmp, &dest).map_err(io)?; }
        Ok((sha, n))
    })();
    let _ = fs::remove_file(&tmp);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("relay-test-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&d).unwrap(); d
    }
    #[test] fn rejects_escapes_and_device_names() {
        let r = tmp();
        for p in ["../x", "a/../../x", "C:/Windows", "x:stream", "NUL", "nul.txt", "COM1", "COM¹", "a./b", "a ", "\\\\srv\\x", "/etc", "a//b", "a\0b"] {
            assert!(resolve(&r, p).is_err(), "{p:?} was accepted");
        }
        assert!(resolve(&r, "ok.txt").is_ok());
    }
    #[cfg(windows)]
    #[test] fn rejects_junction_escape() {
        let (r, outside) = (tmp(), tmp());
        fs::write(outside.join("secret.txt"), "x").unwrap();
        let st = std::process::Command::new("cmd").args(["/C", "mklink", "/J"])
            .arg(r.join("link")).arg(&outside).output().unwrap();
        assert!(st.status.success());
        assert!(resolve(&r, "link/secret.txt").is_err());
        assert!(resolve(&r, "link/new.txt").is_err());
    }
    #[test] fn stale_save_is_a_conflict_and_keeps_newer_content() {
        let f = tmp().join("a.txt");
        let Save::Ok(h1) = save(&f, b"one", None).unwrap() else { panic!() };
        fs::write(&f, "external").unwrap();
        assert!(matches!(save(&f, b"two", Some(&h1)).unwrap(), Save::Conflict(Some(_))));
        assert_eq!(fs::read(&f).unwrap(), b"external");
    }
    #[test] fn snapshot_is_immutable() {
        let d = tmp(); let f = d.join("mod.jar"); fs::write(&f, "v1").unwrap();
        let (sha, n) = snapshot(&f, &d.join("store")).unwrap();
        fs::write(&f, "v2").unwrap();
        assert_eq!(n, 2);
        assert_eq!(fs::read(d.join("store").join(sha)).unwrap(), b"v1");
    }
    #[test] fn protected_and_secret_names() {
        let r = tmp();
        assert!(is_protected(&r, &resolve(&r, "CLAUDE.md").unwrap()));
        fs::create_dir(r.join(".Claude")).unwrap();
        assert!(is_protected(&r, &resolve(&r, ".claude/settings.json").unwrap()));
        assert!(is_secret(&r, &resolve(&r, ".env.local").unwrap()));
        assert!(!is_protected(&r, &resolve(&r, "src.txt").unwrap()));
    }
}
