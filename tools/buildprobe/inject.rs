//! Load a DLL into a running process, the way the launcher loads the match server.
//!   inject.exe <pid> <dll>
type H = *mut core::ffi::c_void;
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> H;
    fn VirtualAllocEx(p: H, at: usize, n: usize, kind: u32, prot: u32) -> usize;
    fn WriteProcessMemory(p: H, at: usize, from: *const u8, n: usize, done: usize) -> i32;
    fn GetModuleHandleA(n: *const u8) -> usize;
    fn GetProcAddress(m: usize, n: *const u8) -> usize;
    fn CreateRemoteThread(p: H, a: usize, b: usize, start: usize, arg: usize, flags: u32, id: usize) -> H;
    fn WaitForSingleObject(h: H, ms: u32) -> u32;
    fn GetExitCodeThread(h: H, code: *mut u32) -> i32;
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let path: Vec<u8> = a[2].replace('/', "\\").encode_utf16().chain([0]).flat_map(|c| c.to_le_bytes()).collect();
    unsafe {
        let p = OpenProcess(0x1FFFFF, 0, a[1].parse().expect("pid"));
        let at = VirtualAllocEx(p, 0, path.len(), 0x3000, 4);
        if at == 0 || WriteProcessMemory(p, at, path.as_ptr(), path.len(), 0) == 0 { eprintln!("could not reach the process: {}", std::io::Error::last_os_error()); std::process::exit(1) }
        let load = GetProcAddress(GetModuleHandleA(b"kernel32.dll\0".as_ptr()), b"LoadLibraryW\0".as_ptr());
        let t = CreateRemoteThread(p, 0, 0, load, at, 0, 0);
        WaitForSingleObject(t, 15000);
        let mut code = 0;
        GetExitCodeThread(t, &mut code);
        println!("{}", if code == 0 { "the DLL did NOT load" } else { "match server loaded" });
        std::process::exit((code == 0) as i32)
    }
}
