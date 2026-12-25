//! Copy a Fortnite build's decrypted code out of a short, invisible run, so it can be scanned.
//!
//! The game's code is encrypted in its .exe (see tools/sigcheck.mjs), so what a build contains can only
//! be read from the running process. This starts the client with no window, no sound and no login, waits
//! until its code has been decrypted, copies the image, and ends it. Nothing in the build is changed.
//!
//! Every Fortnite version shares %LOCALAPPDATA%\FortniteGame\Saved, and even a two-second run rewrites
//! the graphics settings in it, so its Config folder is put back afterwards. The game also tidies away
//! its own backup logs older than a few days, as it does on every start.
//!
//!   rustc --edition 2021 -O -o buildprobe.exe buildprobe.rs
//!   buildprobe.exe <build folder> <output.bin>
//!   node tools/sigcheck.mjs <output.bin>
//!
//! The output is a PE laid out as it is in memory, with its section table rewritten to match, so any
//! tool that reads an .exe can read it. It holds the game's own code: keep it out of the repository.

use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::time::{Duration, Instant};

type Handle = *mut core::ffi::c_void;
#[link(name = "kernel32")]
extern "system" {
    fn ReadProcessMemory(p: Handle, at: usize, buf: *mut u8, n: usize, read: *mut usize) -> i32;
    fn VirtualQueryEx(p: Handle, at: usize, info: *mut [u64; 6], n: usize) -> usize;
    fn VirtualProtectEx(p: Handle, at: usize, n: usize, new: u32, old: *mut u32) -> i32;
    fn K32EnumProcessModules(p: Handle, out: *mut usize, bytes: u32, need: *mut u32) -> i32;
    fn K32GetModuleBaseNameW(p: Handle, m: usize, name: *mut u16, n: u32) -> u32;
}
#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(p: Handle, class: u32, out: *mut usize, len: u32, ret: *mut u32) -> i32;
    fn NtSuspendProcess(p: Handle) -> i32;
}

const PAGE: usize = 4096;

fn read(p: Handle, at: usize, buf: &mut [u8]) -> bool {
    let mut n = 0;
    unsafe { ReadProcessMemory(p, at, buf.as_mut_ptr(), buf.len(), &mut n) != 0 && n == buf.len() }
}
fn u32_at(b: &[u8], i: usize) -> usize {
    u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as usize
}
/// Bits per byte: about 6 for machine code, 8 for encrypted data.
fn entropy(b: &[u8]) -> f64 {
    let mut n = [0usize; 256];
    b.iter().for_each(|&x| n[x as usize] += 1);
    n.iter().filter(|&&c| c > 0).map(|&c| c as f64 / b.len() as f64).map(|p| -p * p.log2()).sum()
}

struct Section { header: usize, name: String, at: usize, size: usize }

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.len() != 3 {
        eprintln!("usage: buildprobe <build folder> <output.bin>");
        std::process::exit(2);
    }
    let dir = std::path::Path::new(&a[1]).join("FortniteGame\\Binaries\\Win64");
    let exe = dir.join("FortniteClient-Win64-Shipping.exe");
    let config = std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_default()).join("FortniteGame\\Saved\\Config\\WindowsClient");
    let settings: Vec<(std::path::PathBuf, Vec<u8>)> = std::fs::read_dir(&config).into_iter().flatten().flatten()
        .filter_map(|e| std::fs::read(e.path()).ok().map(|b| (e.path(), b)))
        .collect();
    let mut child = std::process::Command::new(&exe)
        .current_dir(&dir)
        .creation_flags(0x0800_0000) // no console window
        .env("OPENSSL_ia32cap", "~0x20000000")
        // Without -epicportal the LauncherCheck module closes the game as soon as it has decrypted.
        .args(["-epicapp=Fortnite", "-epicenv=Prod", "-epicportal", "-skippatchcheck", "-nobe", "-noeac"])
        .args(["-nullrhi", "-nosound", "-nosplash", "-unattended"])
        .spawn()
        .unwrap_or_else(|e| { eprintln!("could not start {}: {}", exe.display(), e); std::process::exit(1) });
    let result = probe(&mut child, &a[2]);
    let _ = child.kill();
    let _ = child.wait();
    for (path, was) in &settings {
        if std::fs::read(path).ok().as_ref() != Some(was) {
            match std::fs::write(path, was) {
                Ok(()) => println!("restored {}", path.display()),
                Err(e) => eprintln!("COULD NOT RESTORE {}: {}", path.display(), e),
            }
        }
    }
    match result {
        Ok(()) => println!("game closed"),
        Err(e) => { eprintln!("FAILED: {} (game closed)", e); std::process::exit(1) }
    }
}

fn probe(child: &mut std::process::Child, out: &str) -> Result<(), String> {
    let p = child.as_raw_handle() as Handle;
    let started = Instant::now();

    // PROCESS_BASIC_INFORMATION[1] is the PEB; the image base is 0x10 into it.
    let mut info = [0usize; 6];
    let mut ret = 0;
    unsafe { NtQueryInformationProcess(p, 0, info.as_mut_ptr(), 48, &mut ret) };
    let mut b8 = [0u8; 8];
    if !read(p, info[1] + 0x10, &mut b8) { return Err("could not find the game's image".into()) }
    let base = usize::from_le_bytes(b8);

    let mut head = vec![0u8; PAGE];
    if !read(p, base, &mut head) { return Err("could not read the image header".into()) }
    let nt = u32_at(&head, 0x3c);
    let count = u16::from_le_bytes(head[nt + 6..nt + 8].try_into().unwrap()) as usize;
    let table = nt + 24 + u16::from_le_bytes(head[nt + 20..nt + 22].try_into().unwrap()) as usize;
    let image = u32_at(&head, nt + 24 + 56);
    let sections: Vec<Section> = (0..count).map(|i| table + i * 40).map(|h| Section {
        header: h,
        name: String::from_utf8_lossy(&head[h..h + 8]).trim_end_matches('\0').to_string(),
        size: u32_at(&head, h + 8),
        at: u32_at(&head, h + 12),
    }).collect();
    let code = sections.iter().filter(|s| s.name == ".text").max_by_key(|s| s.size).ok_or("no .text section")?;
    println!("image {} MB, code {} MB", image >> 20, code.size >> 20);

    // 64 pages spread over the code section say whether it has been decrypted.
    let sample = || {
        let mut s = Vec::with_capacity(64 * PAGE);
        let mut page = vec![0u8; PAGE];
        for i in 0..64 {
            if read(p, base + code.at + (code.size / 64 * i & !(PAGE - 1)), &mut page) { s.extend_from_slice(&page) }
        }
        if s.is_empty() { 8.0 } else { entropy(&s) }
    };
    let first = sample();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("the game quit by itself after {:.1}s ({})", started.elapsed().as_secs_f32(), status));
        }
        let now = sample();
        if now < 7.0 {
            println!("decrypted after {:.1}s (entropy {:.2} -> {:.2})", started.elapsed().as_secs_f32(), first, now);
            break;
        }
        if started.elapsed() > Duration::from_secs(45) {
            return Err(format!("still encrypted after 45s (entropy {:.2})", now));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    // Let the stub finish the rest and the engine set its globals, then hold everything still.
    std::thread::sleep(Duration::from_secs(2));
    if let Ok(Some(status)) = child.try_wait() {
        return Err(format!("the game quit just after decrypting ({})", status));
    }
    unsafe { NtSuspendProcess(p) };

    let mut mods = vec![0usize; 512];
    let mut need = 0;
    unsafe { K32EnumProcessModules(p, mods.as_mut_ptr(), 4096, &mut need) };
    let names: Vec<String> = mods.iter().take(need as usize / 8).map(|&m| {
        let mut n = [0u16; 128];
        let len = unsafe { K32GetModuleBaseNameW(p, m, n.as_mut_ptr(), 128) } as usize;
        String::from_utf16_lossy(&n[..len])
    }).collect();
    println!("{} modules; redirect slot loaded: {}", names.len(), names.iter().any(|n| n.contains("Aftermath")));

    let mut dump = vec![0u8; image];
    let mut missing = 0;
    for (i, page) in dump.chunks_mut(PAGE).enumerate() {
        let at = base + i * PAGE;
        if read(p, at, page) { continue }
        // A page the game (or a hook inside it) has closed to readers. It is suspended and about to be
        // ended, so opening the page changes nothing that matters.
        let mut info = [0u64; 6];
        let mut old = 0;
        unsafe { VirtualQueryEx(p, at, &mut info, 48) };
        let ok = unsafe { VirtualProtectEx(p, at, PAGE, 0x40, &mut old) } != 0 && read(p, at, page);
        println!("  page {:#x} was closed (protection {:#x}): {}", i * PAGE, info[4] >> 32, if ok { "read anyway" } else { "NOT read" });
        if !ok { missing += 1 }
    }
    for s in &sections {
        dump.copy_within(s.header + 8..s.header + 12, s.header + 16); // raw size   = virtual size
        dump.copy_within(s.header + 12..s.header + 16, s.header + 20); // raw offset = virtual address
        println!("  {:8} {:>9} bytes  entropy {:.2}", s.name, s.size, entropy(&dump[s.at..(s.at + s.size).min(image)]));
    }
    std::fs::write(out, &dump).map_err(|e| e.to_string())?;
    println!("wrote {} ({} of {} pages unreadable), base {:#x}", out, missing, image / PAGE, base);
    Ok(())
}
