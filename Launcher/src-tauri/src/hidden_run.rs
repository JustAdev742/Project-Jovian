//! Run a program on a desktop nobody is looking at, so it cannot show a window or take the focus.
//!
//! A 7.40 match server draws nothing: `-nullrhi` turns its graphics off. Builds from 2017 ignore that
//! and open a full game window for the whole match (1536x960, measured on 1.10). Hiding that window
//! leaves it on screen for the 8 seconds the game is too busy loading to react. Here it never appears.
//!
//! The launcher runs itself as `--run-hidden <folder> <program> [arguments...]`, because the host agent
//! is Node and cannot choose a desktop. It prints the program's id, passes its output and exit code
//! through, and takes the program down with it.

use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::os::windows::ffi::OsStrExt;

type H = *mut core::ffi::c_void;
#[repr(C)]
struct Startup { cb: u32, a: usize, desktop: *mut u16, title: usize, pos: [u32; 7], flags: u32, show: u16, cb2: u16, b: usize, std: [H; 3] }
#[link(name = "user32")]
extern "system" { fn CreateDesktopW(n: *const u16, a: usize, b: usize, flags: u32, access: u32, sa: usize) -> H; }
#[link(name = "kernel32")]
extern "system" {
    fn CreateProcessW(app: *const u16, cmd: *mut u16, a: usize, b: usize, inherit: i32, flags: u32, env: usize, cwd: *const u16, s: *const Startup, out: *mut [usize; 3]) -> i32;
    fn CreateJobObjectW(a: usize, n: usize) -> H;
    fn SetInformationJobObject(j: H, class: u32, info: *const [u32; 36], len: u32) -> i32;
    fn AssignProcessToJobObject(j: H, p: H) -> i32;
    fn ResumeThread(t: H) -> u32;
    fn TerminateProcess(p: H, code: u32) -> i32;
    fn WaitForSingleObject(h: H, ms: u32) -> u32;
    fn GetExitCodeProcess(h: H, code: *mut u32) -> i32;
    fn GetStdHandle(which: u32) -> H;
    fn SetHandleInformation(h: H, mask: u32, flags: u32) -> i32;
}
fn wide(s: &OsStr) -> Vec<u16> { s.encode_wide().chain([0]).collect() }

/// `args`: the folder to run in, the program, then its arguments. Returns the program's exit code.
/// `dll`: a library to load into it as soon as it runs; without it the program is not left running.
pub fn run(args: &[OsString], dll: Option<&std::path::Path>) -> i32 {
    if args.len() < 2 { eprintln!("usage: <folder> <program> [arguments...]"); return 2 }
    let fail = |what: &str| { eprintln!("{}: {}", what, std::io::Error::last_os_error()); 1 };
    // Fortnite's arguments hold no quotes, so quoting each one whole is enough.
    let line = args[1..].iter().map(|s| format!("\"{}\"", s.to_string_lossy())).collect::<Vec<_>>().join(" ");
    let mut name = wide("NovaHidden".as_ref());
    unsafe {
        if CreateDesktopW(name.as_ptr(), 0, 0, 0, 0x1000_0000, 0).is_null() { return fail("no hidden desktop") } // GENERIC_ALL
        let job = CreateJobObjectW(0, 0);
        let mut limits = [0u32; 36]; // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, 144 bytes
        limits[4] = 0x2000; // LimitFlags = KILL_ON_JOB_CLOSE
        if SetInformationJobObject(job, 9, &limits, 144) == 0 { return fail("no job") }
        let std = [-10i32, -11, -12].map(|n| GetStdHandle(n as u32));
        for h in std { SetHandleInformation(h, 1, 1); } // HANDLE_FLAG_INHERIT
        let s = Startup { cb: 104, a: 0, desktop: name.as_mut_ptr(), title: 0, pos: [0; 7], flags: 0x100, show: 0, cb2: 0, b: 0, std }; // STARTF_USESTDHANDLES
        assert_eq!(std::mem::size_of::<Startup>(), 104);
        let mut p = [0usize; 3];
        // Suspended until it is tied to this process, so it can never be left behind.
        if CreateProcessW(wide(&args[1]).as_ptr(), wide(line.as_ref()).as_mut_ptr(), 0, 0, 1, 0x0800_0004, 0, wide(&args[0]).as_ptr(), &s, &mut p) == 0 { return fail("could not start it") }
        if AssignProcessToJobObject(job, p[0] as H) == 0 {
            let code = fail("could not tie it to this process");
            TerminateProcess(p[0] as H, 1);
            return code;
        }
        println!("NOVA_GAME_PID={}", p[2] as u32);
        let _ = std::io::stdout().flush();
        ResumeThread(p[1] as H);
        if let Some(Err(e)) = dll.map(|d| crate::load_dll::into(p[2] as u32, d)) {
            eprintln!("could not load {:?}: {}", dll, e);
            TerminateProcess(p[0] as H, 1);
            return 1;
        }
        crate::keep_up::until_closed(p[2] as u32, true);
        WaitForSingleObject(p[0] as H, u32::MAX);
        let mut code = 0;
        GetExitCodeProcess(p[0] as H, &mut code);
        code as i32
    }
}
