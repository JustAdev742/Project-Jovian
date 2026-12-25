//! Keep the Epic Games Launcher's window off the screen without closing the program.
//!
//! Fortnite can open Epic's launcher as it starts. Closing it is not safe: one started with
//! -EOSBootstrappedFlag may be what the game is connected to, and killing that once logged players out
//! with "Fortnite was not started correctly". But an ordinary launcher opened through its web link
//! carries the same flag (Epic's own log, 2026-12-25), so sparing the flag also spared the window
//! players see. Hiding the window does what they want and leaves the connection alone. Epic's tray icon
//! still opens it.

type Hwnd = *mut core::ffi::c_void;
#[link(name = "user32")]
extern "system" {
    fn EnumWindows(each: unsafe extern "system" fn(Hwnd, isize) -> i32, data: isize) -> i32;
    fn GetWindowThreadProcessId(w: Hwnd, pid: *mut u32) -> u32;
    fn IsWindowVisible(w: Hwnd) -> i32;
    fn ShowWindowAsync(w: Hwnd, how: i32) -> i32;
}

struct Job<'a> { pids: &'a [u32], hidden: usize }

unsafe extern "system" fn each(w: Hwnd, data: isize) -> i32 {
    let job = &mut *(data as *mut Job);
    let mut pid = 0;
    GetWindowThreadProcessId(w, &mut pid);
    if job.pids.contains(&pid) && IsWindowVisible(w) != 0 {
        ShowWindowAsync(w, 0); // SW_HIDE
        job.hidden += 1;
    }
    1
}

/// Hide every visible window of these processes. Returns how many there were.
pub fn hide(pids: &[u32]) -> usize {
    if pids.is_empty() {
        return 0;
    }
    let mut job = Job { pids, hidden: 0 };
    unsafe { EnumWindows(each, &mut job as *mut Job as isize) };
    job.hidden
}
