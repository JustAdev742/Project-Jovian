//! Which Fortnite a folder holds, read from the game's own program file, and what that version needs.
//!
//! Chapters 1 to 4 differ in how they are started, signed in and hosted. `Profile` is the one place that says how,
//! worked out from the version number alone, so nobody has to choose anything. What the SERVER sends each version is
//! in Main backend/src/version (settings.ts, features.ts).
//!
//! WHY THIS RUNS BEFORE ANYTHING ELSE. Launching closes programs and edits files. Doing that to the current official
//! game would tamper with a live, anti-cheat-protected install, so anything after Chapter 4 is always refused.
//!
//! It only ever refuses what it can positively identify. A build it cannot read is let through as 7.40, because
//! locking someone out of a working 7.40 would be far worse than a failed launch.

use std::io::Read;
use std::path::Path;

/// Versions a match has really been played on. Add one here only after that: everything else in Chapters 1 to 4
/// is started too, but is called untested, because nobody has seen it work.
const PLAYED: &[&str] = &["7.40", "1.10"];
/// Seasons 1 and 2 name a branch and a changelist where later builds name a version. The same list, with its
/// source, is in the server's version/identify.ts; a test keeps the two alike.
const BRANCH_BUILDS: &[(&str, &str)] = &[
    ("3700114", "1.7.2"), ("3724489", "1.8"), ("3729133", "1.8.1"), ("3741772", "1.8.2"), ("3757339", "1.9"),
    ("3775276", "1.9.1"), ("3790078", "1.10"), ("3807424", "1.11"), ("3825894", "2.1"), ("3841827", "2.2"),
    ("3847564", "2.3"), ("3858292", "2.4"), ("3870737", "2.4.2"), ("3889387", "2.5"),
];
/// The last season Nova is meant to reach: 27.x closed Chapter 4.
const LAST_MAJOR: u32 = 27;
/// Nova's match server has code for versions up to 22.40, the end of Chapter 3.
const LAST_HOSTED: u32 = 22;
const WIN64: &str = "FortniteGame\\Binaries\\Win64";

/// Every version the program names itself with ("++Fortnite+Release-7.40", or "…-Cert-CL-3790078" for
/// a listed changelist), as UTF-16 text.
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
            let text: String = buf[i + marker.len()..]
                .chunks_exact(2)
                .map_while(|c| (c[1] == 0 && c[0].is_ascii_graphic()).then_some(c[0] as char))
                .take(24)
                .collect();
            let digits = |s: &str, dot: bool| s.chars().take_while(|c| c.is_ascii_digit() || (dot && *c == '.')).collect::<String>();
            let version = match text.split_once("-CL-").filter(|_| !text.starts_with(|c: char| c.is_ascii_digit())) {
                Some((_, cl)) => {
                    let cl = digits(cl, false);
                    BRANCH_BUILDS.iter().find(|b| b.0 == cl).map(|b| b.1.to_string()).unwrap_or_default()
                }
                None => digits(&text, true).chars().take(12).collect(),
            };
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

/// What Nova knows about a version.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub version: String,
    pub chapter: u32,
    pub season: u32,
    /// Somebody has played a match on it. If not, it may stop at any step.
    pub played: bool,
    /// Nova can run a match on it. If not, players sign in but have no match to join.
    pub can_host: bool,
    #[serde(skip)]
    major: u32,
}

impl Profile {
    /// "7.40", "4.5", "2.4.2". None for anything that is not a version of Chapters 1 to 4.
    fn of(version: &str) -> Option<Profile> {
        let parts: Vec<&str> = version.split('.').collect();
        if !(2..=3).contains(&parts.len()) || parts.iter().any(|p| p.is_empty() || p.len() > 2) {
            return None;
        }
        let major: u32 = parts[0].parse().ok()?;
        let (chapter, season) = match major {
            1..=10 => (1, major),
            11..=18 => (2, major - 10),
            19..=22 => (3, major - 18),
            23..=LAST_MAJOR => (4, major - 22),
            _ => return None,
        };
        let played = PLAYED.contains(&version);
        let minor: u32 = parts[1].parse().ok()?;
        // Nova's match server has no place to count its updates for these, and would crash on the first one
        // (GetReplicationFrame in replication.cpp; docs/research/06 §5.1).
        let crashes = matches!((major, minor), (2, 5) | (3, 0..=3) | (19, 40));
        Some(Profile { version: version.into(), chapter, season, played, can_host: major <= LAST_HOSTED && !crashes, major })
    }

    /// The version all of this was built on. Everything about it stays as it is.
    pub fn is_home(&self) -> bool {
        self.version == "7.40"
    }
    /// Whether it draws even with `-nullrhi`, so that its match server needs the hidden desktop and may not get the
    /// arguments for one that draws nothing. Only 7.40 is known not to. Wrongly `true` costs a little speed, wrongly
    /// `false` shows a second game window.
    pub fn draws(&self) -> bool {
        !self.is_home()
    }
    /// Cobalt goes in the place of NVIDIA's library inside the build. The others get it loaded: see load_dll.rs.
    pub fn cobalt_in_slot(&self) -> bool {
        self.played
    }
    pub fn before(&self, major: u32) -> bool {
        self.major < major
    }
    /// Chat over plain TCP instead of a WebSocket: `chat.xmpp.tcp` in the server's features.ts.
    pub fn old_chat(&self) -> bool {
        self.major < 7
    }
    /// From Chapter 3 the game wants a "Caldera" token, which says which anti-cheat it was started with.
    pub fn wants_caldera(&self) -> bool {
        self.major >= 19
    }
}

/// Ok when Nova can start the folder's version, or cannot tell which it is (None); otherwise the reason, fit
/// to show the player.
pub fn check(base: &Path) -> Result<Option<Profile>, String> {
    let dir = base.join(WIN64);
    let versions = std::fs::File::open(dir.join("FortniteClient-Win64-Shipping.exe"))
        .and_then(versions_in)
        .unwrap_or_default();
    let known: Vec<Profile> = versions.iter().filter_map(|v| Profile::of(v)).collect();
    if let Some(p) = known.iter().find(|p| p.played).or(known.first()) {
        return Ok(Some(p.clone()));
    }

    let has = |suffix: &str| dir.join(format!("FortniteClient-Win64-Shipping_{}.exe", suffix)).exists();
    match versions.first() {
        Some(v) => Err(format!("This folder is Fortnite {}. Nova is for Chapters 1 to 4, so it leaves other versions alone.", v)),
        // The 2017 builds carry no version number, but they came with BattlEye instead of EasyAntiCheat.
        None if has("BE") && !has("EAC") => Err("This is a 2017 version of Fortnite that Nova doesn’t recognise, so it can’t match you with other players on it.".into()),
        None => Ok(None),
    }
}

/// What the folder's version needs. A folder that cannot be read counts as 7.40, as it always has.
pub fn profile(base: &Path) -> Profile {
    check(base).ok().flatten().unwrap_or_else(|| Profile::of("7.40").unwrap())
}

#[tauri::command(async)]
pub fn check_build(path: String) -> Result<Option<Profile>, String> {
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

    fn found(name: &str, text: &str, others: &[&str]) -> Result<Option<Profile>, String> {
        let b = build(name, &[vec![0; 9], wide(text), vec![0; 4]].concat(), others);
        let r = check(&b);
        let _ = std::fs::remove_dir_all(b);
        r
    }

    #[test]
    fn every_season_of_chapters_1_to_4_is_recognised() {
        for (text, version, chapter, season, played, can_host) in [
            ("7.40-CL-5046157", "7.40", 1, 7, true, true),
            ("Cert-CL-3790078", "1.10", 1, 1, true, true),
            ("Next-CL-3870737", "2.4.2", 1, 2, false, true),
            ("2.5-CL-3889387", "2.5", 1, 2, false, false),
            ("3.3-CL-3968866", "3.3", 1, 3, false, false),
            ("3.5-CL-4008490", "3.5", 1, 3, false, true),
            ("4.5-CL-4159770", "4.5", 1, 4, false, true),
            ("10.40-CL-9380822", "10.40", 1, 10, false, true),
            ("12.41-CL-12905909", "12.41", 2, 2, false, true),
            ("18.40-CL-18163738", "18.40", 2, 8, false, true),
            ("19.10-CL-18675304", "19.10", 3, 1, false, true),
            ("19.40-CL-19215531", "19.40", 3, 1, false, false),
            ("22.40-CL-23070899", "22.40", 3, 4, false, true),
            ("23.00-CL-23344627", "23.00", 4, 1, false, false),
            ("27.11-CL-29739262", "27.11", 4, 5, false, false),
        ] {
            let p = found("season", &format!("++Fortnite+Release-{}", text), &["EAC"]).unwrap().unwrap();
            assert_eq!((&p.version[..], p.chapter, p.season, p.played, p.can_host), (version, chapter, season, played, can_host));
        }
    }

    #[test]
    fn newer_or_unknown_versions_are_left_alone() {
        for v in ["28.00", "44.00", "0.6", "7.401"] {
            let said = found("other", &format!("++Fortnite+Release-{}", v), &["EAC_EOS"]).unwrap_err();
            assert!(said.contains(v) && said.contains("leaves other versions alone"), "{}", said);
        }
        assert!(found("2017", "++Fortnite+Release-Cert-CL-3790079", &["BE"]).unwrap_err().contains("doesn’t recognise"));
    }

    /// 7.40 is proven as it is, 1.10 as it is. Nothing about other versions may change either.
    #[test]
    fn what_the_played_versions_get_is_fixed() {
        let p = |v| Profile::of(v).unwrap();
        let what = |p: Profile| (p.draws(), p.cobalt_in_slot(), p.old_chat(), p.wants_caldera());
        assert_eq!(what(p("7.40")), (false, true, false, false));
        assert_eq!(what(p("1.10")), (true, true, true, false));
        assert_eq!(what(p("3.5")), (true, false, true, false));
        assert_eq!(what(p("8.51")), (true, false, false, false));
        assert_eq!(what(p("18.40")), (true, false, false, false));
        assert_eq!(what(p("19.10")), (true, false, false, true));
    }

    #[test]
    fn the_server_knows_the_same_2017_builds() {
        let ts = include_str!("../../../Main backend/src/version/identify.ts");
        let list = ts.split("const BRANCH_BUILDS").nth(1).unwrap().split("};").next().unwrap();
        let theirs: Vec<(&str, &str)> = list.split(&['{', ','][..]).filter_map(|e| {
            let (cl, v) = e.trim().split_once(": '")?;
            Some((cl, v.strip_suffix('\'')?))
        }).collect();
        assert_eq!(theirs, BRANCH_BUILDS);
    }

    #[test]
    fn what_it_cannot_read_is_let_through() {
        let unknown = build("unknown", b"nothing to read here", &["EAC"]);
        assert_eq!(check(&unknown), Ok(None));
        assert_eq!(check(Path::new("Z:\\no\\such\\folder")), Ok(None));
        assert!(profile(&unknown).is_home());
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
