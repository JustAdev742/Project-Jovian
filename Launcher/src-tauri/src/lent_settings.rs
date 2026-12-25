//! Give an older Fortnite its own settings, and put the usual ones back afterwards.
//!
//! Every version saves to the same folder, `%LOCALAPPDATA%\FortniteGame\Saved\Config\WindowsClient`,
//! today's official game included, and builds from 2017 ignore the option that would move it. So before
//! one runs, that folder is copied aside; once no Fortnite is running, what the old version saved is kept
//! for its next run and the usual files go back. If the launcher closes in between, it finishes the job
//! the next time it starts.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const LIVE: &str = "WindowsClient";
/// Holds the usual settings while an older version has the folder. Its existence is what says so.
const ASIDE: &str = "nova-usual-settings";
const WHOSE: &str = "nova-version.txt";

fn root() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("FortniteGame\\Saved\\Config"))
}

/// The files of one folder, not its subfolders: the game keeps none here.
fn copy_files(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        if e.file_type()?.is_file() && e.file_name() != WHOSE {
            fs::copy(e.path(), to.join(e.file_name()))?;
        }
    }
    Ok(())
}

fn put_back_in(root: &Path) -> io::Result<bool> {
    let aside = root.join(ASIDE);
    if !aside.exists() {
        return Ok(false);
    }
    let version = fs::read_to_string(aside.join(WHOSE))?;
    let live = root.join(LIVE);
    copy_files(&live, &root.join(format!("nova-{}", version.trim())))?;
    copy_files(&aside, &live)?;
    // Something the old version added must not stay behind for the others to read.
    for e in fs::read_dir(&live)? {
        let e = e?;
        if e.file_type()?.is_file() && !aside.join(e.file_name()).exists() {
            fs::remove_file(e.path())?; // kept in nova-<version>, copied just above
        }
    }
    fs::remove_dir_all(&aside)?;
    Ok(true)
}

fn lend_in(root: &Path, version: &str) -> io::Result<()> {
    put_back_in(root)?;
    let (live, aside, part) = (root.join(LIVE), root.join(ASIDE), root.join("nova-usual-settings.part"));
    fs::create_dir_all(&live)?;
    let _ = fs::remove_dir_all(&part);
    copy_files(&live, &part)?;
    fs::write(part.join(WHOSE), version)?;
    fs::rename(&part, &aside)?; // only ever there complete
    let own = root.join(format!("nova-{}", version));
    if own.exists() {
        copy_files(&own, &live)?;
    }
    Ok(())
}

/// Before `version` starts. Never a reason not to play: a failure is only logged.
pub fn lend(version: &str) {
    if let Some(r) = root() {
        match lend_in(&r, version) {
            Ok(()) => crate::dbg_log(&format!("settings: Fortnite {} has its own for this run", version)),
            Err(e) => crate::dbg_log(&format!("settings: could not give Fortnite {} its own: {}", version, e)),
        }
    }
}

/// Before 7.40 starts: it must not find an older version's settings that were never put back.
pub fn settle() {
    if let Some(Err(e)) = root().map(|r| put_back_in(&r)) {
        crate::dbg_log(&format!("settings: could not put the usual ones back: {}", e));
    }
}

fn fortnite_running() -> bool {
    let mut s = sysinfo::System::new();
    s.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let running = s.processes().values().any(|p| p.name().to_string_lossy().starts_with("FortniteClient-Win64-Shipping.exe"));
    running
}

/// Put the usual settings back as soon as no Fortnite is running. Does nothing if none are lent.
pub fn put_back_when_closed(first_look: std::time::Duration) {
    let Some(r) = root().filter(|r| r.join(ASIDE).exists()) else { return };
    std::thread::spawn(move || {
        std::thread::sleep(first_look);
        while fortnite_running() {
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
        match put_back_in(&r) {
            Ok(true) => crate::dbg_log("settings: the usual ones are back"),
            Ok(false) => {}
            Err(e) => crate::dbg_log(&format!("settings: could not put the usual ones back yet: {}", e)),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(name: &str) -> PathBuf {
        let r = std::env::temp_dir().join(format!("nova-settings-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&r);
        fs::create_dir_all(r.join(LIVE)).unwrap();
        r
    }
    fn put(r: &Path, f: &str, s: &str) { fs::write(r.join(LIVE).join(f), s).unwrap() }
    fn get(r: &Path, f: &str) -> Option<String> { fs::read_to_string(r.join(LIVE).join(f)).ok() }

    #[test]
    fn each_version_finds_its_own_settings_and_the_usual_ones_survive() {
        let r = at("round");
        put(&r, "GameUserSettings.ini", "usual");
        lend_in(&r, "1.10").unwrap();
        assert_eq!(get(&r, "GameUserSettings.ini").unwrap(), "usual", "the first run starts from what was there");
        put(&r, "GameUserSettings.ini", "old game");
        put(&r, "OnlyOld.ini", "x");
        assert!(put_back_in(&r).unwrap());
        assert_eq!((get(&r, "GameUserSettings.ini").unwrap().as_str(), get(&r, "OnlyOld.ini")), ("usual", None));
        put(&r, "GameUserSettings.ini", "usual, changed since");
        lend_in(&r, "1.10").unwrap();
        assert_eq!((get(&r, "GameUserSettings.ini").unwrap().as_str(), get(&r, "OnlyOld.ini").as_deref()), ("old game", Some("x")));
        put_back_in(&r).unwrap();
        assert_eq!(get(&r, "GameUserSettings.ini").unwrap(), "usual, changed since");
        assert!(!put_back_in(&r).unwrap(), "nothing lent, nothing touched");
        assert!(!r.join(LIVE).join(WHOSE).exists());
        fs::remove_dir_all(r).unwrap();
    }

    #[test]
    fn a_launcher_that_closed_mid_game_does_not_lose_the_usual_settings() {
        let r = at("crash");
        put(&r, "GameUserSettings.ini", "usual");
        lend_in(&r, "1.10").unwrap();
        put(&r, "GameUserSettings.ini", "old game");
        lend_in(&r, "2.5").unwrap(); // the next launch, with the first never put back
        put(&r, "GameUserSettings.ini", "another old game");
        put_back_in(&r).unwrap();
        assert_eq!(get(&r, "GameUserSettings.ini").unwrap(), "usual");
        assert_eq!(fs::read_to_string(r.join("nova-1.10/GameUserSettings.ini")).unwrap(), "old game");
        fs::remove_dir_all(r).unwrap();
    }
}
