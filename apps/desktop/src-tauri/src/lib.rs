//! Tauri 2 desktop shell for the Plexus local dashboard.
//!
//! The shell starts (or reuses) the bundled Next.js standalone server on
//! loopback, shows a native window with an embedded loading page, navigates to
//! the dashboard once ready, manages a tray menu, keeps running in the tray
//! when the window is closed, and stops an owned server on quit.

pub mod app;
pub mod config;
pub mod navigation;
pub mod probe;
pub mod server;
pub mod shell_path;
pub mod tray;

/// Run the Plexus desktop application.
pub fn run() {
    app::run();
}
