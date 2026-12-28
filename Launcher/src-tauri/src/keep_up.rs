//! Stops a busy PC from freezing a match.
//!
//! NVIDIA's driver prepares graphics work on threads at the lowest priority Windows has. When something else keeps
//! every core busy they get no turn at all, and the game waits for them: a 1.10 match server, which draws even though
//! nobody sees it, stood still for 5 to 9 seconds at a time, and once for good (2026-12-26, a simulation using
//! every core). Windows only rescues a starved thread every four seconds or so. Players are pulled back after every pause.
//!
//! A PC that is short of memory gets back what the game no longer uses. After loading, a 1.10 match server holds 2.2 to
//! 2.6 GB, of which it needs about 0.2 GB while it waits for players (measured 2026-12-28). Windows would only take that back
//! once memory has run out, and then from every program alike, the player's own game included.
//!
//! The game itself is also put a step above ordinary programs, and Windows is told not to slow it down for having no
//! visible window.

use std::time::Duration;

type H = *mut core::ffi::c_void;
#[repr(C)]
struct Entry { size: u32, usage: u32, thread: u32, process: u32, base: i32, delta: i32, flags: u32 }
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> H;
    fn SetPriorityClass(p: H, class: u32) -> i32;
    fn SetProcessInformation(p: H, class: u32, info: *const [u32; 3], len: u32) -> i32;
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> H;
    fn Thread32First(s: H, e: *mut Entry) -> i32;
    fn Thread32Next(s: H, e: *mut Entry) -> i32;
    fn OpenThread(access: u32, inherit: i32, id: u32) -> H;
    fn SetThreadPriority(t: H, priority: i32) -> i32;
    fn WaitForSingleObject(h: H, ms: u32) -> u32;
    fn CloseHandle(h: H) -> i32;
    fn GlobalMemoryStatusEx(m: *mut Memory) -> i32;
    fn SetProcessWorkingSetSize(p: H, min: usize, max: usize) -> i32;
    fn K32GetProcessMemoryInfo(p: H, m: *mut Use, len: u32) -> i32;
}
#[repr(C)]
#[derive(Default)]
struct Memory { len: u32, load: u32, total: u64, free: u64, rest: [u64; 5] }
#[repr(C)]
#[derive(Default)]
struct Use { len: u32, faults: u32, most: usize, now: usize, rest: [usize; 6] }

/// Real memory a program has now, in bytes.
fn held(p: H) -> usize {
    let mut u = Use { len: std::mem::size_of::<Use>() as u32, ..Default::default() };
    unsafe { if K32GetProcessMemoryInfo(p, &mut u, u.len) == 0 { 0 } else { u.now } }
}
/// Whether this PC is short of memory: less than a quarter of it is free.
fn short() -> bool {
    let mut m = Memory { len: std::mem::size_of::<Memory>() as u32, ..Default::default() };
    unsafe { GlobalMemoryStatusEx(&mut m) != 0 && m.free < m.total / 4 }
}
/// Hand back everything a program holds; what it really uses it takes again at once, mostly without reading from the
/// disk. Returns whether that was done: not for a program that holds little anyway.
fn hand_back(p: H, more_than: usize) -> bool { held(p) > more_than && unsafe { SetProcessWorkingSetSize(p, usize::MAX, usize::MAX) != 0 } }

/// Ordinary programs run at 8, so a thread at 8 or lower waits its turn behind whatever keeps the PC busy. The driver's
/// are at 1; the game puts some of its own workers at 8, and waits for those too (measured 2026-12-26, 1.10).
const STARVED: i32 = 8;

/// Seconds: a match server loads for about a minute, and needs everything it reads then; and never too often after that.
const LOADING: u32 = 75;
const AGAIN: u32 = 60;
/// Bytes. In a match it needs less than this (0.6 GB with one player, measured 2026-12-28).
const MUCH: usize = 1 << 30;

/// Lift every starved thread of a program to 9: above ordinary programs, below the program's own normal threads (10).
/// Returns how many there were.
fn lift(pid: u32) -> u32 {
    let mut lifted = 0;
    unsafe {
        let all = CreateToolhelp32Snapshot(4, 0); // TH32CS_SNAPTHREAD
        if all as isize == -1 { return 0 }
        let mut e = Entry { size: std::mem::size_of::<Entry>() as u32, usage: 0, thread: 0, process: 0, base: 0, delta: 0, flags: 0 };
        let mut more = Thread32First(all, &mut e);
        while more != 0 {
            if e.process == pid && e.base <= STARVED {
                let t = OpenThread(0x20, 0, e.thread); // THREAD_SET_INFORMATION
                if !t.is_null() {
                    if SetThreadPriority(t, -1) != 0 { lifted += 1 } // THREAD_PRIORITY_BELOW_NORMAL
                    CloseHandle(t);
                }
            }
            more = Thread32Next(all, &mut e);
        }
        CloseHandle(all);
    }
    lifted
}

/// Look after a program until it closes. Blocks; the driver adds threads as it goes, so it looks once a second.
/// `host`: it is a match nobody looks at, so it gives up memory first. Never for the game the player is playing.
pub fn until_closed(pid: u32, host: bool) {
    unsafe {
        let p = OpenProcess(0x0010_1300, 0, pid); // SYNCHRONIZE | PROCESS_SET_INFORMATION | PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION
        if p.is_null() { return }
        SetPriorityClass(p, 0x8000); // ABOVE_NORMAL_PRIORITY_CLASS
        // ProcessPowerThrottling: version 1; take charge of execution speed (1) and timer resolution (4); both off.
        SetProcessInformation(p, 4, &[1, 5, 0], 12);
        let mut wait = LOADING;
        loop {
            lift(pid); // after the class is raised, or its normal threads would still be at 8
            wait = wait.saturating_sub(1);
            if host && wait == 0 && short() && hand_back(p, MUCH) { wait = AGAIN }
            if WaitForSingleObject(p, 1000) != 0x102 { break } // anything but "still running"
        }
        CloseHandle(p);
    }
}

/// The same, on a thread of its own.
pub fn watch(pid: u32) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        until_closed(pid, false);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Both tests look at this program's own priority, and one changes it.
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    use std::os::windows::io::AsRawHandle;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetThreadPriority(t: H) -> i32;
        fn GetPriorityClass(p: H) -> u32;
        fn GetCurrentProcess() -> H;
        fn GetCurrentProcessId() -> u32;
    }

    #[test]
    fn lifts_a_starved_thread_and_leaves_the_others() {
        let (stop, wait) = std::sync::mpsc::channel::<()>();
        let (stop2, wait2) = std::sync::mpsc::channel::<()>();
        let starved = std::thread::spawn(move || { let _ = wait.recv(); });
        let normal = std::thread::spawn(move || { let _ = wait2.recv(); });
        unsafe {
            let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            // As until_closed does it: the class first. cargo's own class comes back at the end.
            let class = GetPriorityClass(GetCurrentProcess());
            assert_ne!(SetPriorityClass(GetCurrentProcess(), 0x8000), 0);
            assert_ne!(SetThreadPriority(starved.as_raw_handle() as H, -15), 0); // THREAD_PRIORITY_IDLE
            let lifted = lift(GetCurrentProcessId());
            let after = (GetThreadPriority(starved.as_raw_handle() as H), GetThreadPriority(normal.as_raw_handle() as H));
            SetPriorityClass(GetCurrentProcess(), class);
            assert!(lifted >= 1);
            assert_eq!(after, (-1, 0));
        }
        drop((stop, stop2));
        let _ = (starved.join(), normal.join());
    }

    #[test]
    fn hands_back_memory_that_is_not_used() {
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 3 127.0.0.1 >nul"]).spawn().unwrap();
        let h = child.as_raw_handle() as H;
        std::thread::sleep(Duration::from_millis(400));
        let before = held(h);
        assert!(before > 1 << 20, "{}", before);
        assert!(!hand_back(h, usize::MAX)); // holds little: left alone
        assert!(hand_back(h, 0));
        assert!(held(h) < before, "{} then {}", before, held(h));
        child.wait().unwrap();
        let _ = short(); // depends on the PC, but must not fail
    }

    #[test]
    fn looks_after_a_program_until_it_closes() {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 3 127.0.0.1 >nul"]).spawn().unwrap();
        let class_before = unsafe { GetPriorityClass(GetCurrentProcess()) };
        let h = child.as_raw_handle() as H;
        let pid = child.id();
        let t = std::thread::spawn(move || until_closed(pid, true));
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(unsafe { GetPriorityClass(h) }, 0x8000);
        child.wait().unwrap();
        t.join().unwrap(); // returns once it is gone
        assert_eq!(unsafe { GetPriorityClass(GetCurrentProcess()) }, class_before);
        until_closed(u32::MAX - 1, true); // no such program: nothing happens
    }
}
