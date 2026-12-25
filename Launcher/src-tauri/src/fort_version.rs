//! Which Fortnite a folder holds, read from the game's own program file.
//!
//! WHY THIS RUNS BEFORE ANYTHING ELSE. Launching replaces a library inside the build and writes a
//! settings file into it. Chapters 1 to 4 are the goal, but each version has to be made to work and
//! proven, so `PLAYABLE` lists the ones that are. Doing it to the current official game would tamper with
//! a live, anti-cheat-protected install, so anything after Chapter 4 is never on the list. A 1.10 folder got as far as both edits before the launch failed with
//! "FortniteClient-Win64-Shipping_EAC.exe not found", which told the player nothing.
//!
//! It only ever refuses what it can positively identify. A build it cannot read is let through, because
//! locking someone out of a working 7.40 would be far worse than a failed launch.

use std::io::Read;
use std::path::Path;

/// Versions a match has really been played on. Add one here only after that.
const PLAYABLE: &[&str] = &["7.40"];
/// The last season Nova is meant to reach: 27.x closed Chapter 4.
const LAST_MAJOR: u32 = 27;
const WIN64: &str = "FortniteGame\\Binaries\\Win64";

/// Every version number the program names itself with ("++Fortnite+Release-7.40"), as UTF-16 text.
fn versions_in(mut file: impl Read) -> std::io::Result<Vec<String>> {
    const TAIL: usize = 128; // longer than the marker and a version, so neither is lost between reads
    let marker: Vec<u8> = "++Fortnite+Release-".encode_utf16().flat_map(|c| c.to_le_bytes()).collect();
    let mut found: Vec<String> = Vec::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; 4 << 20];

    loop {
        let n = file.read(&mut chunk)?;
        buf.extend_from_slice(&chunk[..n]);
        let end = if n == 0 { buf.len() } else { buf.len().saturating_sub(TAIL) };

        for i in 0..end {
            if buf[i] != b'+' || !buf[i..].starts_with(&marker) {
                continue;
            }
            let version: String = buf[i + marker.len()..]
                .chunks_exact(2)
                .map_while(|c| (c[1] == 0 && (c[0].is_ascii_digit() || c[0] == b'.')).then_some(c[0] as char))
                .take(12)
                .collect();
            if version.contains('.') && !found.contains(&version) {
                found.push(version);
            }
        }
        if n == 0 {
            return Ok(found);
        }
        buf.drain(..end);
    }
}

/// Ok when the folder is a playable version or cannot be identified; otherwise the reason, fit to show the player.
pub fn check(base: &Path) -> Result<(), String> {
    let dir = base.join(WIN64);
    let versions = std::fs::File::open(dir.join("FortniteClient-Win64-Shipping.exe"))
        .and_then(versions_in)
        .unwrap_or_default();
    if versions.iter().any(|v| PLAYABLE.contains(&v.as_str())) {
        return Ok(());
    }

    let has = |suffix: &str| dir.join(format!("FortniteClient-Win64-Shipping_{}.exe", suffix)).exists();
    let what = match versions.first() {
        Some(v) => format!("Fortnite {}", v),
        // The 2017 builds carry no version number, but they came with BattlEye instead of EasyAntiCheat.
        None if has("BE") && !has("EAC") => "a 2017 version of Fortnite".to_string(),
        None => return Ok(()),
    };
    let major: u32 = versions.first().and_then(|v| v.split('.').next()?.parse().ok()).unwrap_or(1);
    Err(if major > LAST_MAJOR {
        format!("This folder is {}. Nova is for Chapters 1 to 4, so it leaves newer versions alone.", what)
    } else {
        format!("This folder is {}. Nova can’t run that version yet. So far it runs {}.", what, PLAYABLE.join(", "))
    })
}

#[tauri::command(async)]
pub fn check_build(path: String) -> Result<(), String> {
    check(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wide(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(|c| c.to_le_bytes()).collect()
    }
    fn build(name: &str, exe: &[u8], others: &[&str]) -> std::path::PathBuf {
        let base = std::env::temp_dir().join(format!("nova-fort-{}-{}", std::process::id(), name));
        let dir = base.join(WIN64);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("FortniteClient-Win64-Shipping.exe"), exe).unwrap();
        for o in others {
            std::fs::write(dir.join(format!("FortniteClient-Win64-Shipping_{}.exe", o)), b"").unwrap();
        }
        base
    }

    #[test]
    fn plays_740_and_names_anything_else() {
        let ok = build("740", &[vec![0; 9], wide("++Fortnite+Release-7.40-CL-5046157")].concat(), &["EAC"]);
        assert_eq!(check(&ok), Ok(()));
        let live = build("live", &wide("++Fortnite+Release-44.00\0"), &["EAC_EOS"]);
        let said = check(&live).unwrap_err();
        assert!(said.contains("Fortnite 44.00") && said.contains("leaves newer versions alone"));
        let near = build("7401", &wide("++Fortnite+Release-7.401\0"), &["EAC"]);
        assert!(check(&near).is_err());
        let old = build("2017", &wide("++Fortnite+Release-Cert-CL-3790078"), &["BE"]);
        let said = check(&old).unwrap_err();
        assert!(said.contains("2017") && said.contains("yet"));
        let last = build("2711", &wide("++Fortnite+Release-27.11\0"), &["EAC_EOS"]);
        assert!(check(&last).unwrap_err().contains("yet"));
        for b in [ok, live, near, old, last] { let _ = std::fs::remove_dir_all(b); }
    }

    #[test]
    fn what_it_cannot_read_is_let_through() {
        let unknown = build("unknown", b"nothing to read here", &["EAC"]);
        assert_eq!(check(&unknown), Ok(()));
        assert_eq!(check(Path::new("Z:\\no\\such\\folder")), Ok(()));
        let _ = std::fs::remove_dir_all(unknown);
    }

    #[test]
    fn a_version_split_between_two_reads_is_still_found() {
        for lead in [(4 << 20) - 60, (4 << 20) - 20, (4 << 20) - 1, 4 << 20] {
            let exe = [vec![b'+'; lead], wide("++Fortnite+Release-7.40\0"), vec![0; 300]].concat();
            assert_eq!(versions_in(&exe[..]).unwrap(), vec!["7.40"], "lead {}", lead);
        }
    }

    /// The real builds on this PC, when they are there: `cargo test -- --ignored real_builds --nocapture`.
    #[test]
    #[ignore]
    fn real_builds() {
        for p in std::env::var("NOVA_TEST_BUILDS").unwrap_or_default().split(';').filter(|p| !p.is_empty()) {
            let t = std::time::Instant::now();
            println!("{} -> {:?} in {} ms", p, check(Path::new(p)), t.elapsed().as_millis());
        }
    }
}
