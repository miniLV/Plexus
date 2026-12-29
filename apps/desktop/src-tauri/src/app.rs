//! Tauri application wiring: window, tray, worker thread, lifecycle and
//! startup-failure reporting.
//!
//! The Tauri event loop stays thin. Server startup and route navigation run on a
//! single worker thread fed by a channel, so tray clicks, the initial launch,
//! dock re-open, and second-instance activation are serialized and never spawn
//! two dashboard servers.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

use tauri::menu::MenuBuilder;
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
#[cfg(target_os = "macos")]
use tauri_plugin_sparkle_updater::SparkleUpdaterExt;
use url::Url;

use crate::config::{
    resolve_launch_config, LaunchConfig, LaunchInputs, Platform, APP_NAME, DEFAULT_HOST,
    LOG_DIR_ENV, NODE_BIN_ENV, PORT_ENV, RUNTIME_DIR_ENV, RUNTIME_DIR_NAME, WINDOW_TITLE,
};
use crate::navigation::{
    decide_navigation, decide_window_open, open_external_url, NavigationAction, WindowOpenAction,
};
use crate::server::{EnsureError, ServerManager};
use crate::tray::{
    is_check_for_updates_menu_id, is_quit_menu_id, plexus_route_url, route_for_menu_id,
    tray_icon_image, tray_icon_is_template, TrayRoute, DEFAULT_TRAY_ROUTE, QUIT_MENU_ID,
    QUIT_MENU_LABEL, TRAY_ROUTES,
};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ID: &str = "plexus-tray";
/// Window geometry mirrors the Electron shell (`apps/desktop/src/main.ts`).
const WINDOW_WIDTH: f64 = 1280.0;
const WINDOW_HEIGHT: f64 = 860.0;
const MIN_WINDOW_WIDTH: f64 = 940.0;
const MIN_WINDOW_HEIGHT: f64 = 640.0;
/// Plexus light-theme background (`--plexus-bg: 245 244 237`), so the loading
/// page does not flash a mismatched surface color on launch.
const WINDOW_BACKGROUND: Color = Color(0xf5, 0xf4, 0xed, 0xff);
const DIALOG_MESSAGE_LIMIT: usize = 1_800;
const ERROR_DIALOG_TITLE: &str = "Plexus could not start";

enum ShellCommand {
    OpenRoute(TrayRoute),
    ShowWindow,
}

#[derive(Default)]
struct EndingState {
    /// Set as soon as quit/failure handling starts: close requests stop hiding,
    /// startup cancellation is observed, and no error dialog is shown.
    quitting: AtomicBool,
    /// Only one owner (quit flow or failure flow) may drive the exit sequence.
    quit_started: AtomicBool,
    /// Set once the owned server has been stopped and it is safe to exit.
    cleanup_done: AtomicBool,
    /// Ensure at most one startup error dialog is presented.
    error_reported: AtomicBool,
}

struct ShellState {
    /// `Err` carries an actionable launch-configuration error, reported through
    /// the same error page/dialog path as server startup failures.
    config: Result<LaunchConfig, String>,
    server: ServerManager,
    app_base_url: Mutex<Option<Url>>,
    ending: EndingState,
    /// Incremented whenever the user closes/hides the window, so an in-flight
    /// route load does not pop the window back open after the user hid it.
    hide_generation: AtomicU64,
    command_tx: Mutex<Option<Sender<ShellCommand>>>,
}

impl ShellState {
    fn is_quitting(&self) -> bool {
        self.ending.quitting.load(Ordering::SeqCst)
    }

    fn app_base_url(&self) -> Option<Url> {
        self.app_base_url
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set_app_base_url(&self, url: Url) {
        *self
            .app_base_url
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(url);
    }

    fn hide_generation(&self) -> u64 {
        self.hide_generation.load(Ordering::SeqCst)
    }

    fn bump_hide_generation(&self) -> u64 {
        self.hide_generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn send(&self, command: ShellCommand) {
        let sender = self
            .command_tx
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(sender) = sender {
            let _ = sender.send(command);
        }
    }
}

/// Run the Tauri application and its event loop.
pub fn run() {
    let builder = tauri::Builder::default()
        // The single-instance plugin must be registered first.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            handle_second_instance(app);
        }))
        .plugin(tauri_plugin_dialog::init());

    // Sparkle is macOS-only; Windows/Linux builds keep the existing shell.
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_sparkle_updater::init());

    let builder = builder
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                eprintln!(
                    "[plexus] page loaded: {} (webview {})",
                    payload.url(),
                    webview.label()
                );
            }
        })
        .setup(setup_app);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building the Plexus desktop application");
    app.run(handle_run_event);
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config = resolve_launch_config(launch_inputs(app), |path| path.is_file());
    if let Err(error) = &config {
        eprintln!("[plexus] launch configuration error: {error}");
    }

    let (command_tx, command_rx) = mpsc::channel::<ShellCommand>();
    let state = Arc::new(ShellState {
        config,
        server: ServerManager::new(DEFAULT_HOST).with_login_shell_path(),
        app_base_url: Mutex::new(None),
        ending: EndingState::default(),
        hide_generation: AtomicU64::new(0),
        command_tx: Mutex::new(Some(command_tx)),
    });
    app.manage(Arc::clone(&state));

    let window = create_main_window(app, Arc::clone(&state))?;
    let _ = window.show();

    let tray_app = app.handle().clone();
    if let Err(error) = create_tray(&tray_app, Arc::clone(&state)) {
        // Headless/CI hosts may not have a tray or AppIndicator. The window,
        // hide-on-close, and quit cleanup still work; the tray is best-effort.
        eprintln!("[plexus] could not create tray icon; continuing without one: {error}");
    }

    let signal_handle = app.handle().clone();
    if let Err(error) = ctrlc::set_handler(move || begin_quit(&signal_handle)) {
        eprintln!("[plexus] could not install SIGINT/SIGTERM handler: {error}");
    }

    let worker_handle = app.handle().clone();
    let worker_state = Arc::clone(&state);
    thread::spawn(move || worker_loop(worker_handle, worker_state, command_rx));
    state.send(ShellCommand::OpenRoute(DEFAULT_TRAY_ROUTE));
    Ok(())
}

fn launch_inputs(app: &tauri::App) -> LaunchInputs {
    // Outside a bundle, `cargo run` / `tauri dev` executes the binary from
    // `target/<profile>/` and `resource_dir()` does not contain the staged
    // runtime. Fall back to `src-tauri/resources/plexus` in debug builds;
    // PLEXUS_DESKTOP_RUNTIME_DIR remains the explicit override.
    let dev_fallback_runtime_dir = if cfg!(debug_assertions) {
        Some(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join(RUNTIME_DIR_NAME),
        )
    } else {
        None
    };

    LaunchInputs {
        args: std::env::args().skip(1).collect(),
        env_runtime_dir: env_path(RUNTIME_DIR_ENV),
        env_node_bin: env_path(NODE_BIN_ENV),
        env_port: std::env::var(PORT_ENV)
            .ok()
            .filter(|value| !value.trim().is_empty()),
        env_log_dir: env_path(LOG_DIR_ENV),
        resource_dir: app.path().resource_dir().ok(),
        dev_fallback_runtime_dir,
        exe_dir: current_exe_dir(),
        home_dir: app.path().home_dir().ok(),
        platform: Some(Platform::current()),
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn current_exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

fn create_main_window(
    app: &mut tauri::App,
    state: Arc<ShellState>,
) -> Result<WebviewWindow, tauri::Error> {
    let navigation_state = Arc::clone(&state);
    let new_window_state = Arc::clone(&state);
    let new_window_app = app.handle().clone();

    let window =
        WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::App("index.html".into()))
            .title(WINDOW_TITLE)
            .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
            .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
            .center()
            .resizable(true)
            .background_color(WINDOW_BACKGROUND)
            .on_navigation(move |url| {
                match decide_navigation(url, navigation_state.app_base_url().as_ref()) {
                    NavigationAction::Allow => true,
                    NavigationAction::External => {
                        let _ = open_external_url(url);
                        false
                    }
                    NavigationAction::Deny => false,
                }
            })
            .on_new_window(move |url, _features| -> NewWindowResponse<tauri::Wry> {
                match decide_window_open(&url, new_window_state.app_base_url().as_ref()) {
                    WindowOpenAction::InApp => {
                        if let Some(main) = new_window_app.get_webview_window(MAIN_WINDOW_LABEL) {
                            let _ = main.navigate(url);
                            show_and_focus_window(&main);
                        }
                    }
                    WindowOpenAction::External => {
                        let _ = open_external_url(&url);
                    }
                    WindowOpenAction::Deny => {}
                }
                NewWindowResponse::Deny
            })
            .build()?;

    let event_state = Arc::clone(&state);
    let event_window = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if event_state.is_quitting() {
                return;
            }
            // Closing the window keeps Plexus reachable from the tray.
            api.prevent_close();
            event_state.bump_hide_generation();
            let _ = event_window.hide();
        }
    });

    Ok(window)
}

fn create_tray(app: &AppHandle, state: Arc<ShellState>) -> tauri::Result<()> {
    let mut menu = MenuBuilder::new(app);
    for route in TRAY_ROUTES {
        menu = menu.text(route.id, route.label);
    }
    let menu = menu.separator();
    // Update checks are currently macOS-only; Windows support is TBD.
    #[cfg(target_os = "macos")]
    let menu = menu.text(
        crate::tray::CHECK_FOR_UPDATES_MENU_ID,
        crate::tray::CHECK_FOR_UPDATES_MENU_LABEL,
    );
    let menu = menu.text(QUIT_MENU_ID, QUIT_MENU_LABEL).build()?;

    let icon = tray_icon_image()?;
    let menu_state = Arc::clone(&state);
    let click_state = Arc::clone(&state);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(tray_icon_is_template())
        .tooltip(APP_NAME)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app_handle, event| {
            handle_menu_event(app_handle, event.id().as_ref(), &menu_state);
        })
        .on_tray_icon_event(move |_tray, event| {
            if matches!(event, TrayIconEvent::DoubleClick { .. }) {
                click_state.send(ShellCommand::ShowWindow);
            }
        })
        .build(app)?;
    Ok(())
}

fn handle_menu_event(app: &AppHandle, id: &str, state: &Arc<ShellState>) {
    if is_check_for_updates_menu_id(id) {
        check_for_updates(app);
        return;
    }
    if is_quit_menu_id(id) {
        begin_quit(app);
        return;
    }
    if let Some(route) = route_for_menu_id(id) {
        state.send(ShellCommand::OpenRoute(route));
    }
}

fn check_for_updates(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let Some(updater) = app.sparkle_updater() else {
            report_update_error(
                app,
                "Updates can only be checked from the packaged Plexus macOS app.",
            );
            return;
        };
        if let Err(error) = updater.check_for_updates() {
            report_update_error(app, &format!("Could not check for updates: {error}"));
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

#[cfg(target_os = "macos")]
fn report_update_error(app: &AppHandle, message: &str) {
    eprintln!("[plexus] {message}");
    let _ = app
        .dialog()
        .message(message.to_string())
        .title("Check for Updates")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .show(|_| {});
}

fn handle_second_instance(app: &AppHandle) {
    eprintln!("[plexus] second instance launched; focusing the existing window");
    if let Some(state) = app.try_state::<Arc<ShellState>>() {
        // Focus/show only: a second launch should not reset the route the user
        // is currently viewing (mirrors the Electron `showWindow` behavior).
        state.send(ShellCommand::ShowWindow);
    } else if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        show_and_focus_window(&window);
    }
}

fn worker_loop(app: AppHandle, state: Arc<ShellState>, commands: Receiver<ShellCommand>) {
    for command in commands {
        if state.is_quitting() {
            break;
        }
        match command {
            ShellCommand::ShowWindow => show_main_window(&app),
            ShellCommand::OpenRoute(route) => {
                if let Err(message) = perform_open_route(&app, &state, route) {
                    if state.is_quitting() {
                        break;
                    }
                    report_startup_failure(&app, &state, message);
                    break;
                }
            }
        }
    }
}

fn perform_open_route(
    app: &AppHandle,
    state: &Arc<ShellState>,
    route: TrayRoute,
) -> Result<(), String> {
    let hidden_before = state.hide_generation();
    let config = match &state.config {
        Ok(config) => config,
        Err(message) => return Err(message.clone()),
    };

    let info = match state.server.ensure(config, &|| state.is_quitting()) {
        Ok(info) => info,
        Err(EnsureError::Cancelled) => return Ok(()),
        Err(EnsureError::Failed(message)) => return Err(message),
    };
    if state.is_quitting() {
        return Ok(());
    }

    if info.reused {
        eprintln!(
            "[plexus] reusing existing Plexus dashboard at {} (left running on quit)",
            info.base_url
        );
    } else {
        eprintln!(
            "[plexus] started owned Plexus dashboard at {} (stopped on quit)",
            info.base_url
        );
    }

    if let Ok(base_url) = Url::parse(&info.base_url) {
        state.set_app_base_url(base_url);
    }

    let target = plexus_route_url(&info.base_url, route.path);
    let target_url = Url::parse(&target)
        .map_err(|error| format!("Could not build the Plexus dashboard URL {target}: {error}"))?;

    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Ok(());
    };
    let already_there = window
        .url()
        .map(|current| current.as_str() == target_url.as_str())
        .unwrap_or(false);
    if !already_there {
        eprintln!("[plexus] navigating dashboard window to {target}");
        window
            .navigate(target_url)
            .map_err(|error| format!("Could not load the Plexus dashboard at {target}: {error}"))?;
    }

    // Respect a close/hide that happened while the server was starting or the
    // page was loading: navigate the hidden window, but do not pop it open.
    if state.is_quitting() || state.hide_generation() != hidden_before {
        return Ok(());
    }
    show_and_focus_window(&window);
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    match app.get_webview_window(MAIN_WINDOW_LABEL) {
        Some(window) => show_and_focus_window(&window),
        None => {
            if let Some(state) = app.try_state::<Arc<ShellState>>() {
                state.send(ShellCommand::OpenRoute(DEFAULT_TRAY_ROUTE));
            }
        }
    }
}

fn show_and_focus_window(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// Start the quit sequence exactly once: mark quitting, stop an owned server on
/// a background thread (so the UI thread never blocks), then exit cleanly.
fn begin_quit(app: &AppHandle) {
    let Some(state) = app.try_state::<Arc<ShellState>>() else {
        app.exit(0);
        return;
    };
    let state = Arc::clone(state.inner());
    state.ending.quitting.store(true, Ordering::SeqCst);
    if state.ending.quit_started.swap(true, Ordering::SeqCst) {
        // Another flow owns the exit. If it already stopped the server (for
        // example the startup-error dialog is open), honour this quit request
        // instead of swallowing the signal.
        if state.ending.cleanup_done.load(Ordering::SeqCst) {
            app.exit(0);
        }
        return;
    }

    eprintln!("[plexus] shutting down; stopping an owned dashboard server if any");
    let handle = app.clone();
    thread::spawn(move || {
        state.server.stop();
        state.ending.cleanup_done.store(true, Ordering::SeqCst);
        handle.exit(0);
    });
}

fn report_startup_failure(app: &AppHandle, state: &Arc<ShellState>, message: String) {
    if state.ending.error_reported.swap(true, Ordering::SeqCst) {
        return;
    }
    // If a user-initiated quit already owns the exit sequence, let it finish
    // without surfacing a startup error dialog.
    if state.ending.quit_started.swap(true, Ordering::SeqCst) {
        return;
    }
    state.ending.quitting.store(true, Ordering::SeqCst);
    eprintln!("[plexus] could not start the Plexus dashboard: {message}");

    // Stop any owned server before showing the dialog so no child survives
    // while the user reads the error.
    state.server.stop();
    state.ending.cleanup_done.store(true, Ordering::SeqCst);

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.eval(error_page_script(&message));
        let _ = window.show();
        let _ = window.set_focus();
    }

    let _ = app
        .dialog()
        .message(dialog_message(&message))
        .title(ERROR_DIALOG_TITLE)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::Ok)
        .blocking_show();

    app.exit(1);
}

fn handle_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        RunEvent::ExitRequested { api, code, .. } => {
            // `code: None` means a user/OS quit request (Cmd+Q, app menu Quit,
            // logout). Clean up the owned server before allowing the exit.
            // `code: Some(_)` comes from our own `app.exit(...)` after cleanup.
            if code.is_none() {
                let Some(state) = app.try_state::<Arc<ShellState>>() else {
                    return;
                };
                if state.ending.cleanup_done.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_exit();
                begin_quit(app);
            }
        }
        RunEvent::Exit => {
            // Last-resort cleanup for exit paths that bypassed ExitRequested.
            if let Some(state) = app.try_state::<Arc<ShellState>>() {
                state.ending.quitting.store(true, Ordering::SeqCst);
                state.server.stop();
                state.ending.cleanup_done.store(true, Ordering::SeqCst);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                if let Some(state) = app.try_state::<Arc<ShellState>>() {
                    state.send(ShellCommand::ShowWindow);
                } else if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    show_and_focus_window(&window);
                }
            }
        }
        _ => {}
    }
}

/// JavaScript evaluated on the embedded loading page to switch it into its
/// error state. JSON-encoding keeps arbitrary log output from breaking out of
/// the string literal.
fn error_page_script(message: &str) -> String {
    let payload = serde_json::to_string(message)
        .unwrap_or_else(|_| "\"Plexus could not start.\"".to_string());
    format!(
        "(function(){{var message={payload};if(window.__plexusShowError){{window.__plexusShowError(message);}}else{{window.__plexusPendingError=message;}}}})();"
    )
}

/// Keep the native error dialog readable while the embedded error page keeps
/// the full message and the log file holds the complete server output.
fn dialog_message(message: &str) -> String {
    if message.chars().count() <= DIALOG_MESSAGE_LIMIT {
        return message.to_string();
    }
    let prefix: String = message.chars().take(DIALOG_MESSAGE_LIMIT).collect();
    format!("{prefix}\n… (truncated; see the log file above for the full output)")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::WINDOW_TITLE;

    fn test_state() -> (Arc<ShellState>, Receiver<ShellCommand>) {
        let (tx, rx) = mpsc::channel();
        let state = Arc::new(ShellState {
            config: Err("not used in this test".to_string()),
            server: ServerManager::new(DEFAULT_HOST),
            app_base_url: Mutex::new(None),
            ending: EndingState::default(),
            hide_generation: AtomicU64::new(0),
            command_tx: Mutex::new(Some(tx)),
        });
        (state, rx)
    }

    #[test]
    fn window_contract_matches_the_electron_shell() {
        assert_eq!(WINDOW_TITLE, "Plexus Agent Config");
        assert_eq!(WINDOW_WIDTH, 1280.0);
        assert_eq!(WINDOW_HEIGHT, 860.0);
        assert_eq!(MIN_WINDOW_WIDTH, 940.0);
        assert_eq!(MIN_WINDOW_HEIGHT, 640.0);
        assert_eq!(WINDOW_BACKGROUND, Color(0xf5, 0xf4, 0xed, 0xff));
        assert_eq!(MAIN_WINDOW_LABEL, "main");
    }

    #[test]
    fn hide_generation_tracks_close_and_hide_events() {
        let (state, _rx) = test_state();
        assert_eq!(state.hide_generation(), 0);
        assert_eq!(state.bump_hide_generation(), 1);
        assert_eq!(state.bump_hide_generation(), 2);
        assert_eq!(state.hide_generation(), 2);
    }

    #[test]
    fn state_stores_app_base_url_for_navigation_policy() {
        let (state, _rx) = test_state();
        assert!(state.app_base_url().is_none());
        let base = Url::parse("http://127.0.0.1:7777").expect("parse url");
        state.set_app_base_url(base.clone());
        assert_eq!(state.app_base_url(), Some(base));
    }

    #[test]
    fn state_sends_route_and_show_commands_to_the_worker() {
        let (state, rx) = test_state();
        state.send(ShellCommand::OpenRoute(DEFAULT_TRAY_ROUTE));
        state.send(ShellCommand::ShowWindow);
        match rx.recv().expect("first command") {
            ShellCommand::OpenRoute(route) => assert_eq!(route, DEFAULT_TRAY_ROUTE),
            ShellCommand::ShowWindow => panic!("expected route command first"),
        }
        assert!(matches!(
            rx.recv().expect("second command"),
            ShellCommand::ShowWindow
        ));
    }

    #[test]
    fn error_page_script_json_escapes_the_message() {
        let script = error_page_script("line 1\nline \"2\" \\ end");
        assert!(script.starts_with("(function(){var message="), "{script}");
        assert!(script.contains("\\n"), "{script}");
        assert!(script.contains("\\\"2\\\""), "{script}");
        assert!(script.contains("__plexusShowError"), "{script}");
        // The payload must stay on one line so no raw newline breaks the JS.
        assert!(!script.contains('\n'), "{script}");
    }

    #[test]
    fn dialog_message_truncates_only_long_messages() {
        let short = "Plexus dashboard server exited before it became ready.";
        assert_eq!(dialog_message(short), short);

        let long = "x".repeat(DIALOG_MESSAGE_LIMIT + 500);
        let summarized = dialog_message(&long);
        assert!(summarized.contains("truncated"), "{summarized}");
        assert!(summarized.chars().count() < long.chars().count());
        assert!(summarized.starts_with(&"x".repeat(DIALOG_MESSAGE_LIMIT)));
    }

    #[test]
    fn ending_state_starts_clean() {
        let (state, _rx) = test_state();
        assert!(!state.is_quitting());
        assert!(!state.ending.quit_started.load(Ordering::SeqCst));
        assert!(!state.ending.cleanup_done.load(Ordering::SeqCst));
        assert!(!state.ending.error_reported.load(Ordering::SeqCst));
    }
}
