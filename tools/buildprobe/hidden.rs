//! The launcher's hidden-desktop runner on its own, for the other probes.
//!   hidden.exe <folder to run in> <program> [arguments...]
#[path = "../../Launcher/src-tauri/src/hidden_run.rs"]
mod hidden_run;
#[path = "../../Launcher/src-tauri/src/keep_up.rs"]
#[allow(dead_code)]
mod keep_up;
#[path = "../../Launcher/src-tauri/src/load_dll.rs"]
mod load_dll;
fn main() {
    // The launcher loads its own Cobalt for --with-cobalt; here the environment says which one.
    let mut args: Vec<_> = std::env::args_os().skip(1).filter(|a| a != "--run-hidden").collect();
    let with = args.first().is_some_and(|a| a == "--with-cobalt");
    if with { args.remove(0); }
    let dll = with.then(|| std::path::PathBuf::from(std::env::var_os("NOVA_TEST_COBALT").expect("NOVA_TEST_COBALT")));
    std::process::exit(hidden_run::run(&args, dll.as_deref()))
}
