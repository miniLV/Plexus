//! Navigation policy for the Tauri webview and system-browser hand-off.
//!
//! Mirrors the Electron shell's rules:
//! - the embedded loading page and the local Plexus dashboard stay in-app;
//! - external `http(s)` and `mailto` links open in the system browser;
//! - every other scheme (and malformed URLs) is denied.
//!
//! One deliberate Tauri-specific extension: the embedded loading page is served
//! from the app's own protocol (`tauri://localhost` / `http://tauri.localhost`),
//! so the first navigation to the loopback dashboard is cross-origin. Loopback
//! web URLs are therefore treated as internal while the app base URL is not yet
//! established, and loopback URLs on the dashboard's own port remain internal
//! afterwards (`localhost` vs `127.0.0.1` spelling of the same server).

use std::process::{Command, Stdio};

use url::{Host, Url};

use crate::config::Platform;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavigationAction {
    Allow,
    External,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowOpenAction {
    InApp,
    External,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalOpenCommand {
    pub program: String,
    pub args: Vec<String>,
}

const EXTERNAL_PROTOCOLS: [&str; 3] = ["http", "https", "mailto"];

fn is_loopback_host(host: Option<Host<&str>>) -> bool {
    match host {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

/// Whether `url` is served by the Tauri app itself (embedded loading page).
fn is_app_embedded_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => matches!(url.host_str(), Some("localhost") | Some("127.0.0.1") | None),
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost")),
        _ => false,
    }
}

fn is_loopback_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && is_loopback_host(url.host())
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host() == b.host()
        && a.port_or_known_default() == b.port_or_known_default()
}

fn app_base_is_web(base: &Url) -> bool {
    matches!(base.scheme(), "http" | "https") && base.host().is_some()
}

/// Internal targets are the embedded app, the dashboard origin, and (for
/// startup / alternate loopback spellings) the dashboard's loopback port.
fn is_internal(url: &Url, app_base_url: Option<&Url>) -> bool {
    if is_app_embedded_url(url) {
        return true;
    }
    match app_base_url.filter(|base| app_base_is_web(base)) {
        Some(base) => {
            if same_origin(url, base) {
                return true;
            }
            if is_loopback_web(base)
                && is_loopback_web(url)
                && url.scheme() == base.scheme()
                && url.port_or_known_default() == base.port_or_known_default()
            {
                return true;
            }
            false
        }
        // Before the server is ready, allow loopback HTTP navigation so the
        // embedded loading page can be replaced by the dashboard.
        None => is_loopback_web(url),
    }
}

fn decide(target: &Url, app_base_url: Option<&Url>) -> WindowOpenAction {
    if is_internal(target, app_base_url) {
        return WindowOpenAction::InApp;
    }
    if EXTERNAL_PROTOCOLS.contains(&target.scheme()) {
        return WindowOpenAction::External;
    }
    WindowOpenAction::Deny
}

/// Policy for in-window navigations (`on_navigation`).
pub fn decide_navigation(target: &Url, app_base_url: Option<&Url>) -> NavigationAction {
    match decide(target, app_base_url) {
        WindowOpenAction::InApp => NavigationAction::Allow,
        WindowOpenAction::External => NavigationAction::External,
        WindowOpenAction::Deny => NavigationAction::Deny,
    }
}

/// Policy for `window.open` / `target=_blank` requests (`on_new_window`).
pub fn decide_window_open(target: &Url, app_base_url: Option<&Url>) -> WindowOpenAction {
    decide(target, app_base_url)
}

/// String convenience wrapper; malformed targets are always denied.
pub fn decide_navigation_str(target: &str, app_base_url: Option<&str>) -> NavigationAction {
    let Ok(target) = Url::parse(target) else {
        return NavigationAction::Deny;
    };
    let base = app_base_url.and_then(|value| Url::parse(value).ok());
    decide_navigation(&target, base.as_ref())
}

/// String convenience wrapper; malformed targets are always denied.
pub fn decide_window_open_str(target: &str, app_base_url: Option<&str>) -> WindowOpenAction {
    let Ok(target) = Url::parse(target) else {
        return WindowOpenAction::Deny;
    };
    let base = app_base_url.and_then(|value| Url::parse(value).ok());
    decide_window_open(&target, base.as_ref())
}

/// Command used to hand an external URL to the system browser.
pub fn external_open_command(url: &str, platform: Platform) -> ExternalOpenCommand {
    if platform.is_macos() {
        ExternalOpenCommand {
            program: "open".to_string(),
            args: vec![url.to_string()],
        }
    } else if platform.is_windows() {
        ExternalOpenCommand {
            program: "cmd".to_string(),
            args: vec![
                "/C".to_string(),
                "start".to_string(),
                String::new(),
                url.to_string(),
            ],
        }
    } else {
        ExternalOpenCommand {
            program: "xdg-open".to_string(),
            args: vec![url.to_string()],
        }
    }
}

/// Open an already-validated external target in the system browser.
///
/// Only `http(s)` and `mailto` URLs are accepted; the process is spawned
/// without a shell so URL characters cannot be interpreted as commands.
pub fn open_external_url(target: &Url) -> Result<(), String> {
    if !EXTERNAL_PROTOCOLS.contains(&target.scheme()) {
        return Err(format!(
            "Refusing to open unsupported external URL scheme: {}",
            target.scheme()
        ));
    }
    let command = external_open_command(target.as_str(), Platform::current());
    Command::new(&command.program)
        .args(&command.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open {} in the system browser: {error}", target))
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP_BASE: &str = "http://127.0.0.1:7777";

    fn url(value: &str) -> Url {
        Url::parse(value).expect("valid test URL")
    }

    fn base() -> Url {
        url(APP_BASE)
    }

    #[test]
    fn allows_same_origin_dashboard_navigation() {
        let app = base();
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:7777/skills"), Some(&app)),
            NavigationAction::Allow
        );
        assert_eq!(
            decide_navigation(
                &url("http://127.0.0.1:7777/agents/claude-code?tab=1"),
                Some(&app)
            ),
            NavigationAction::Allow
        );
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:7777"), Some(&app)),
            NavigationAction::Allow
        );
    }

    #[test]
    fn allows_embedded_tauri_loading_page() {
        let app = base();
        for embedded in [
            "tauri://localhost/index.html",
            "tauri://localhost/",
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/index.html",
        ] {
            assert_eq!(
                decide_navigation(&url(embedded), Some(&app)),
                NavigationAction::Allow,
                "{embedded}"
            );
            assert_eq!(
                decide_navigation(&url(embedded), None),
                NavigationAction::Allow,
                "{embedded}"
            );
        }
    }

    #[test]
    fn allows_loopback_navigation_before_the_app_base_is_known() {
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:7777/"), None),
            NavigationAction::Allow
        );
        assert_eq!(
            decide_navigation(&url("http://localhost:7777/skills"), None),
            NavigationAction::Allow
        );
        assert_eq!(
            decide_navigation(&url("http://[::1]:7777/"), None),
            NavigationAction::Allow
        );
        // External sites still open in the system browser rather than in-app.
        assert_eq!(
            decide_navigation(&url("https://github.com/miniLV/Plexus"), None),
            NavigationAction::External
        );
    }

    #[test]
    fn allows_alternate_loopback_spelling_on_the_plexus_port() {
        let app = base();
        assert_eq!(
            decide_navigation(&url("http://localhost:7777/skills"), Some(&app)),
            NavigationAction::Allow
        );
        assert_eq!(
            decide_navigation(&url("http://[::1]:7777/"), Some(&app)),
            NavigationAction::Allow
        );
    }

    #[test]
    fn sends_external_http_and_mailto_links_to_the_system_browser() {
        let app = base();
        assert_eq!(
            decide_navigation(&url("https://github.com/miniLV/Plexus"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("http://example.com/docs"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("mailto:hi@example.com"), Some(&app)),
            NavigationAction::External
        );
    }

    #[test]
    fn treats_a_different_loopback_port_as_external_after_startup() {
        let app = base();
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:9999/"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("http://localhost:9999/"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("https://127.0.0.1:7777/"), Some(&app)),
            NavigationAction::External
        );
    }

    #[test]
    fn denies_unsafe_schemes_and_malformed_urls() {
        let app = base();
        for target in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<h1>hi</h1>",
            "plexus://open",
            "about:blank",
            "ftp://example.com/file",
        ] {
            assert_eq!(
                decide_navigation(&url(target), Some(&app)),
                NavigationAction::Deny,
                "{target}"
            );
        }
        for malformed in ["not a url", "::::", "http://", ""] {
            assert_eq!(
                decide_navigation_str(malformed, Some(APP_BASE)),
                NavigationAction::Deny,
                "{malformed}"
            );
        }
    }

    #[test]
    fn denies_lookalike_hosts_that_only_embed_the_loopback_text() {
        let app = base();
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1.evil.example/"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(
                &url("http://evil.example/http://127.0.0.1:7777/"),
                Some(&app)
            ),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:7777@evil.example/"), Some(&app)),
            NavigationAction::External
        );
        assert_eq!(
            decide_navigation(&url("http://user@127.0.0.1:7777/"), Some(&app)),
            NavigationAction::Allow
        );
    }

    #[test]
    fn window_open_policy_keeps_same_origin_in_app() {
        let app = base();
        assert_eq!(
            decide_window_open(&url("http://127.0.0.1:7777/skills"), Some(&app)),
            WindowOpenAction::InApp
        );
        assert_eq!(
            decide_window_open(&url("http://localhost:7777/skills"), Some(&app)),
            WindowOpenAction::InApp
        );
        assert_eq!(
            decide_window_open_str("http://127.0.0.1:7777/agents/codex", Some(APP_BASE)),
            WindowOpenAction::InApp
        );
    }

    #[test]
    fn window_open_policy_hands_external_links_to_the_browser() {
        let app = base();
        assert_eq!(
            decide_window_open(&url("https://github.com/miniLV/Plexus"), Some(&app)),
            WindowOpenAction::External
        );
        assert_eq!(
            decide_window_open(&url("mailto:hi@example.com"), Some(&app)),
            WindowOpenAction::External
        );
        assert_eq!(
            decide_window_open_str("https://example.com", None),
            WindowOpenAction::External
        );
    }

    #[test]
    fn window_open_policy_denies_unsafe_or_malformed_targets() {
        let app = base();
        for target in ["file:///etc/passwd", "javascript:alert(1)", "plexus://open"] {
            assert_eq!(
                decide_window_open(&url(target), Some(&app)),
                WindowOpenAction::Deny,
                "{target}"
            );
        }
        for malformed in ["::::", "not a url", ""] {
            assert_eq!(
                decide_window_open_str(malformed, Some(APP_BASE)),
                WindowOpenAction::Deny,
                "{malformed}"
            );
        }
    }

    #[test]
    fn external_open_commands_use_platform_native_openers() {
        assert_eq!(
            external_open_command("https://github.com/miniLV/Plexus", Platform::MacOs),
            ExternalOpenCommand {
                program: "open".to_string(),
                args: vec!["https://github.com/miniLV/Plexus".to_string()],
            }
        );
        assert_eq!(
            external_open_command("https://github.com/miniLV/Plexus", Platform::Linux),
            ExternalOpenCommand {
                program: "xdg-open".to_string(),
                args: vec!["https://github.com/miniLV/Plexus".to_string()],
            }
        );
        assert_eq!(
            external_open_command("mailto:hi@example.com", Platform::Windows),
            ExternalOpenCommand {
                program: "cmd".to_string(),
                args: vec![
                    "/C".to_string(),
                    "start".to_string(),
                    String::new(),
                    "mailto:hi@example.com".to_string(),
                ],
            }
        );
        // Unknown Unix-like hosts fall back to xdg-open rather than a shell.
        assert_eq!(
            external_open_command("https://example.com", Platform::Other).program,
            "xdg-open"
        );
    }

    #[test]
    fn open_external_url_rejects_unsupported_schemes_before_spawning() {
        for unsafe_url in ["file:///etc/passwd", "javascript:alert(1)", "plexus://open"] {
            let target = url(unsafe_url);
            let error = open_external_url(&target).expect_err("unsafe URL must be rejected");
            assert!(error.contains("unsupported external URL scheme"), "{error}");
        }
    }
}
