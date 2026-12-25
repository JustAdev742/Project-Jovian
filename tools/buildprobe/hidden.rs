//! The launcher's hidden-desktop runner on its own, for the other probes.
//!   hidden.exe <folder to run in> <program> [arguments...]
#[path = "../../Launcher/src-tauri/src/hidden_run.rs"]
mod hidden_run;
fn main() {
    std::process::exit(hidden_run::run(&std::env::args_os().skip(1).filter(|a| a != "--run-hidden").collect::<Vec<_>>()))
}
