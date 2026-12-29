//! Tray/menu routes and platform tray-icon selection.
//!
//! Route data mirrors the Electron shell so the tray menu keeps the same items
//! and order: `Open Plexus`, `Skills`, `Skill Market`, `Rules`, `MCP Servers`,
//! a separator, and `Quit Plexus`.

use url::Url;

use crate::config::Platform;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayRoute {
    pub id: &'static str,
    pub label: &'static str,
    pub path: &'static str,
}

pub const OPEN_PLEXUS_ROUTE: TrayRoute = TrayRoute {
    id: "open",
    label: "Open Plexus",
    path: "/",
};

/// Route opened on launch, dock activate, and second-instance focus.
pub const DEFAULT_TRAY_ROUTE: TrayRoute = OPEN_PLEXUS_ROUTE;

/// Routes reachable directly from the tray / menu bar menu.
pub const TRAY_ROUTES: &[TrayRoute] = &[
    OPEN_PLEXUS_ROUTE,
    TrayRoute {
        id: "skills",
        label: "Skills",
        path: "/skills",
    },
    TrayRoute {
        id: "market",
        label: "Skill Market",
        path: "/market",
    },
    TrayRoute {
        id: "rules",
        label: "Rules",
        path: "/rules",
    },
    TrayRoute {
        id: "mcp",
        label: "MCP Servers",
        path: "/mcp",
    },
];

/// Menu item id that checks for a newer app build.
pub const CHECK_FOR_UPDATES_MENU_ID: &str = "check-for-updates";
pub const CHECK_FOR_UPDATES_MENU_LABEL: &str = "Check for Updates…";

/// Menu item id that quits the desktop shell (and stops an owned server).
pub const QUIT_MENU_ID: &str = "quit";
pub const QUIT_MENU_LABEL: &str = "Quit Plexus";

/// Map a tray menu event id to a dashboard route.
pub fn route_for_menu_id(id: &str) -> Option<TrayRoute> {
    TRAY_ROUTES.iter().copied().find(|route| route.id == id)
}

pub fn is_check_for_updates_menu_id(id: &str) -> bool {
    id == CHECK_FOR_UPDATES_MENU_ID
}

pub fn is_quit_menu_id(id: &str) -> bool {
    id == QUIT_MENU_ID
}

/// Resolve a dashboard route against the local Plexus server origin.
///
/// Mirrors the Electron `plexusRouteUrl` helper: the base origin is preserved
/// while path, query, and fragment come from `route_path`.
pub fn plexus_route_url(base_url: &str, route_path: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let raw_path = if route_path.trim().is_empty() {
        "/"
    } else {
        route_path
    };
    let candidate = if raw_path.starts_with('/') {
        format!("http://plexus.invalid{raw_path}")
    } else {
        format!("http://plexus.invalid/{raw_path}")
    };
    let Ok(route) = Url::parse(&candidate) else {
        return format!("{base}/{}", raw_path.trim_start_matches('/'));
    };
    match Url::parse(base) {
        Ok(mut target) => {
            target.set_path(route.path());
            target.set_query(route.query());
            target.set_fragment(route.fragment());
            target.to_string()
        }
        Err(_) => format!("{base}{}", route.path()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayIconSpec {
    pub file: &'static str,
    pub template: bool,
}

/// Pick the menu-bar image style for the platform. macOS menu bar icons are
/// template images (monochrome + alpha); Windows and Linux use a color icon.
///
/// Tauri's tray-icon crate renders a single image on macOS at 18pt, so the
/// 32x32 `@2x` template asset is used there for a crisp Retina result; the
/// Windows/Linux tray uses the 32x32 color asset.
pub fn tray_icon_for_platform(platform: Platform) -> TrayIconSpec {
    if platform.is_macos() {
        TrayIconSpec {
            file: "trayTemplate@2x.png",
            template: true,
        }
    } else {
        TrayIconSpec {
            file: "tray.png",
            template: false,
        }
    }
}

#[cfg(target_os = "macos")]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/trayTemplate@2x.png");
#[cfg(not(target_os = "macos"))]
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray.png");

/// Whether the compiled tray icon is a macOS template image.
pub const fn tray_icon_is_template() -> bool {
    cfg!(target_os = "macos")
}

/// Decode the embedded tray icon for the current platform.
pub fn tray_icon_image() -> tauri::Result<tauri::image::Image<'static>> {
    tauri::image::Image::from_bytes(TRAY_ICON_BYTES).map(|image| image.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn tray_routes_match_the_electron_menu_contract() {
        let routes: Vec<(&str, &str, &str)> = TRAY_ROUTES
            .iter()
            .map(|route| (route.id, route.label, route.path))
            .collect();
        assert_eq!(
            routes,
            vec![
                ("open", "Open Plexus", "/"),
                ("skills", "Skills", "/skills"),
                ("market", "Skill Market", "/market"),
                ("rules", "Rules", "/rules"),
                ("mcp", "MCP Servers", "/mcp"),
            ]
        );
        assert_eq!(DEFAULT_TRAY_ROUTE, OPEN_PLEXUS_ROUTE);
        assert_eq!(CHECK_FOR_UPDATES_MENU_ID, "check-for-updates");
        assert_eq!(CHECK_FOR_UPDATES_MENU_LABEL, "Check for Updates…");
        assert_eq!(QUIT_MENU_ID, "quit");
        assert_eq!(QUIT_MENU_LABEL, "Quit Plexus");
    }

    #[test]
    fn menu_ids_resolve_to_routes_and_quit() {
        assert_eq!(
            route_for_menu_id("market").map(|route| route.path),
            Some("/market")
        );
        assert_eq!(route_for_menu_id("open").map(|route| route.path), Some("/"));
        assert_eq!(route_for_menu_id("missing"), None);
        assert!(is_check_for_updates_menu_id(CHECK_FOR_UPDATES_MENU_ID));
        assert!(!is_check_for_updates_menu_id("open"));
        assert!(is_quit_menu_id("quit"));
        assert!(is_quit_menu_id(QUIT_MENU_ID));
        assert!(!is_quit_menu_id("open"));
    }

    #[test]
    fn route_urls_resolve_against_the_loopback_origin() {
        assert_eq!(
            plexus_route_url("http://127.0.0.1:7777", "/"),
            "http://127.0.0.1:7777/"
        );
        assert_eq!(
            plexus_route_url("http://127.0.0.1:7777/", "/skills"),
            "http://127.0.0.1:7777/skills"
        );
        assert_eq!(
            plexus_route_url("http://127.0.0.1:7777", "market"),
            "http://127.0.0.1:7777/market"
        );
        assert_eq!(
            plexus_route_url("http://127.0.0.1:7777", "/agents/claude-code?tab=1#rules"),
            "http://127.0.0.1:7777/agents/claude-code?tab=1#rules"
        );
        assert_eq!(
            plexus_route_url("http://127.0.0.1:7777", ""),
            "http://127.0.0.1:7777/"
        );
    }

    #[test]
    fn every_tray_route_resolves_to_the_expected_url() {
        for route in TRAY_ROUTES {
            let expected = if route.path == "/" {
                "http://127.0.0.1:7790/".to_string()
            } else {
                format!("http://127.0.0.1:7790{}", route.path)
            };
            assert_eq!(
                plexus_route_url("http://127.0.0.1:7790", route.path),
                expected
            );
        }
    }

    #[test]
    fn tray_icon_style_matches_platform() {
        assert_eq!(
            tray_icon_for_platform(Platform::MacOs),
            TrayIconSpec {
                file: "trayTemplate@2x.png",
                template: true,
            }
        );
        for platform in [Platform::Windows, Platform::Linux, Platform::Other] {
            let spec = tray_icon_for_platform(platform);
            assert_eq!(spec.file, "tray.png");
            assert!(!spec.template);
        }
    }

    #[test]
    fn embedded_tray_icon_matches_platform_choice_and_is_a_valid_png() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let spec = tray_icon_for_platform(Platform::current());
        let bytes = std::fs::read(manifest.join("icons").join(spec.file))
            .unwrap_or_else(|error| panic!("read icons/{}: {error}", spec.file));
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        assert!(bytes.len() > 100);
        assert_eq!(tray_icon_is_template(), cfg!(target_os = "macos"));
        let image = tray_icon_image().expect("decode embedded tray icon");
        assert_eq!((image.width(), image.height()), (32, 32));
    }

    #[test]
    fn app_icon_assets_expected_by_the_bundler_are_present() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        for icon in [
            "icons/32x32.png",
            "icons/128x128.png",
            "icons/128x128@2x.png",
            "icons/icon.png",
            "icons/icon.icns",
            "icons/icon.ico",
        ] {
            let path = manifest.join(icon);
            assert!(path.is_file(), "missing bundle icon {icon}");
        }
        let png = std::fs::read(manifest.join("icons/icon.png")).expect("read icon.png");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        let ico = std::fs::read(manifest.join("icons/icon.ico")).expect("read icon.ico");
        assert_eq!(&ico[..4], &[0, 0, 1, 0]);
    }
}
