//! Load a DLL into a game that has just been started.
//!
//! 7.40 and 1.10 load Cobalt by themselves, because it takes the place of NVIDIA's Aftermath library in their
//! folder. That needs a build that has the library and loads it at start, which is proven for those two only. Every
//! other version gets Cobalt this way, as Reboot Launcher does for all of them, and its folder is left as it was.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::time::{Duration, Instant};

type H = *mut core::ffi::c_void;
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> H;
    fn CloseHandle(h: H) -> i32;
    fn VirtualAllocEx(p: H, at: usize, n: usize, kind: u32, prot: u32) -> usize;
    fn VirtualFreeEx(p: H, at: usize, n: usize, kind: u32) -> i32;
    fn WriteProcessMemory(p: H, at: usize, from: *const u8, n: usize, done: usize) -> i32;
    fn GetModuleHandleA(n: *const u8) -> usize;
    fn GetProcAddress(m: usize, n: *const u8) -> usize;
    fn CreateRemoteThread(p: H, a: usize, b: usize, start: usize, arg: usize, flags: u32, id: usize) -> H;
    fn WaitForSingleObject(h: H, ms: u32) -> u32;
    fn GetExitCodeThread(h: H, code: *mut u32) -> i32;
}

unsafe fn load(p: H, path: &[u8]) -> Result<(), String> {
    let why = |what: &str| format!("{}: {}", what, std::io::Error::last_os_error());
    let at = VirtualAllocEx(p, 0, path.len(), 0x3000, 4); // committed, read and write
    if at == 0 {
        return Err(why("no memory in the game"));
    }
    if WriteProcessMemory(p, at, path.as_ptr(), path.len(), 0) == 0 {
        return Err(why("could not write to the game"));
    }
    // kernel32 sits at the same address in every process until Windows restarts.
    let start = GetProcAddress(GetModuleHandleA(b"kernel32.dll\0".as_ptr()), b"LoadLibraryW\0".as_ptr());
    let t = CreateRemoteThread(p, 0, 0, start, at, 0, 0);
    if t.is_null() {
        return Err(why("could not start a thread in the game"));
    }
    let ended = WaitForSingleObject(t, 20_000) == 0;
    let mut code = 0;
    GetExitCodeThread(t, &mut code);
    CloseHandle(t);
    if !ended {
        return Err("the game took too long to load it".into()); // still reading the path, so it is not freed
    }
    VirtualFreeEx(p, at, 0, 0x8000);
    // The low half of the library's address: 0 is what LoadLibrary returns when it fails.
    if code == 0 { Err("the game refused to load it".into()) } else { Ok(()) }
}

/// A process that is only just starting can refuse, so this tries for a few seconds.
pub fn into(pid: u32, dll: &Path) -> Result<(), String> {
    if !dll.is_file() {
        return Err(format!("{} is missing", dll.display()));
    }
    let path: Vec<u8> = dll.as_os_str().encode_wide().chain([0]).flat_map(|c| c.to_le_bytes()).collect();
    let until = Instant::now() + Duration::from_secs(8);
    unsafe {
        // PROCESS_CREATE_THREAD | QUERY_INFORMATION | VM_OPERATION | VM_READ | VM_WRITE | SYNCHRONIZE
        let p = OpenProcess(0x0010_043A, 0, pid);
        if p.is_null() {
            return Err(format!("could not open the game: {}", std::io::Error::last_os_error()));
        }
        let result = loop {
            let r = load(p, &path);
            if r.is_ok() || Instant::now() > until || WaitForSingleObject(p, 0) == 0 {
                break r;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        CloseHandle(p);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn loads_a_library_into_another_process_and_says_when_it_cannot() {
        // cmd waits for input that never comes, and has no reason to load winmm itself.
        let mut other = Command::new("cmd").arg("/Q").stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
        let sys = Path::new(&std::env::var("SystemRoot").unwrap()).join("System32");
        let ok = into(other.id(), &sys.join("winmm.dll"));
        let missing = into(other.id(), &sys.join("no-such-library.dll"));
        let not_one = std::env::temp_dir().join(format!("nova-not-a-dll-{}.dll", std::process::id()));
        std::fs::write(&not_one, b"text").unwrap();
        let refused = into(other.id(), &not_one);
        let _ = other.kill();
        let _ = other.wait();
        let _ = std::fs::remove_file(&not_one);
        assert_eq!(ok, Ok(()));
        assert!(missing.unwrap_err().contains("missing"));
        assert!(refused.unwrap_err().contains("refused"));
    }
}
