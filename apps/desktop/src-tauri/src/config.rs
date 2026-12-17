//! Pure launch-configuration resolution for the Tauri desktop shell.
//!
//! This module intentionally has no Tauri types so every rule can be unit
//! tested without a GUI or an event loop. `app.rs` gathers the real process
//! environment and passes it in as [`LaunchInputs`].

use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "Plexus";
pub const WINDOW_TITLE: &str = "Plexus Agent Config";
pub const DEFAULT_PORT: u16 = 7777;
pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const MAX_PORT_ATTEMPTS: u32 = 20;
pub const MAX_START_ATTEMPTS: u32 = 3;

/// Dashboard entry inside the staged standalone runtime.
pub const SERVER_JS_REL_PATH: &str = "apps/web/server.js";
/// Folder name of the runtime inside the Tauri resource directory.
pub const RUNTIME_DIR_NAME: &str = "plexus";
/// Default folder (under the user's home) for Plexus desktop-owned files.
pub const DESKTOP_DIR_REL_PATH: &str = ".config/plexus/desktop";
/// Server stdout/stderr log created inside the desktop directory.
pub const SERVER_LOG_FILE: &str = "server.log";

pub const RUNTIME_DIR_ENV: &str = "PLEXUS_DESKTOP_RUNTIME_DIR";
pub const NODE_BIN_ENV: &str = "PLEXUS_DESKTOP_NODE_BIN";
pub const PORT_ENV: &str = "PLEXUS_PORT";
pub const LOG_DIR_ENV: &str = "PLEXUS_DESKTOP_LOG_DIR";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Windows,
    Linux,
    Other,
}

impl Platform {
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "linux") {
            Self::Linux
        } else {
            Self::Other
        }
    }

    pub fn from_os_str(value: &str) -> Self {
        match value {
            "macos" | "darwin" => Self::MacOs,
            "windows" | "win32" => Self::Windows,
            "linux" => Self::Linux,
            _ => Self::Other,
        }
    }

    pub const fn is_windows(self) -> bool {
        matches!(self, Self::Windows)
    }

    pub const fn is_macos(self) -> bool {
        matches!(self, Self::MacOs)
    }
}

/// The Node sidecar filename Tauri copies next to the main executable.
pub const fn node_binary_name(platform: Platform) -> &'static str {
    if platform.is_windows() {
        "node.exe"
    } else {
        "node"
    }
}

/// Parse a positive TCP port (`1..=65535`). Non-numeric or out-of-range values
/// are ignored, matching the Electron shell's tolerant `--port` handling.
pub fn parse_port_value(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let parsed: u32 = trimmed.parse().ok()?;
    if (1..=u16::MAX as u32).contains(&parsed) {
        Some(parsed as u16)
    } else {
        None
    }
}

fn port_from_args(args: &[String]) -> Option<u16> {
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if arg == "--port" || arg == "-p" {
            if let Some(next) = args.get(index + 1) {
                if let Some(port) = parse_port_value(next) {
                    return Some(port);
                }
                index += 2;
                continue;
            }
        } else if let Some(value) = arg.strip_prefix("--port=") {
            if let Some(port) = parse_port_value(value) {
                return Some(port);
            }
        } else if let Some(value) = arg.strip_prefix("-p=") {
            if let Some(port) = parse_port_value(value) {
                return Some(port);
            }
        }
        index += 1;
    }
    None
}

/// Preferred dashboard port: explicit `--port`/`-p` flag wins over
/// `PLEXUS_PORT`, which wins over the reserved Plexus port 7777.
pub fn resolve_preferred_port(args: &[String], env_port: Option<&str>) -> u16 {
    port_from_args(args)
        .or_else(|| env_port.and_then(parse_port_value))
        .unwrap_or(DEFAULT_PORT)
}

/// Resolve the staged standalone runtime directory.
///
/// `PLEXUS_DESKTOP_RUNTIME_DIR` is an explicit override: if it is set but does
/// not contain `apps/web/server.js`, we fail instead of silently falling back.
/// Otherwise `<resource_dir>/plexus` is used, with an optional development
/// fallback (`src-tauri/resources/plexus`) when the binary runs outside a
/// bundle.
pub fn resolve_runtime_dir<F>(
    env_override: Option<&Path>,
    resource_dir: Option<&Path>,
    dev_fallback: Option<&Path>,
    mut is_file: F,
) -> Result<PathBuf, String>
where
    F: FnMut(&Path) -> bool,
{
    let has_server = |dir: &Path, is_file: &mut F| is_file(&dir.join(SERVER_JS_REL_PATH));

    if let Some(dir) = env_override {
        if has_server(dir, &mut is_file) {
            return Ok(dir.to_path_buf());
        }
        return Err(format!(
            "{RUNTIME_DIR_ENV} does not contain {SERVER_JS_REL_PATH}: {}",
            dir.display()
        ));
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(resource_dir) = resource_dir {
        candidates.push(resource_dir.join(RUNTIME_DIR_NAME));
    }
    if let Some(fallback) = dev_fallback {
        let fallback = fallback.to_path_buf();
        if !candidates.contains(&fallback) {
            candidates.push(fallback);
        }
    }

    for candidate in &candidates {
        if has_server(candidate, &mut is_file) {
            return Ok(candidate.clone());
        }
    }

    let checked = if candidates.is_empty() {
        "(none: no resource directory is available)".to_string()
    } else {
        candidates
            .iter()
            .map(|candidate| candidate.join(SERVER_JS_REL_PATH).display().to_string())
            .collect::<Vec<_>>()
            .join(", ")
    };
    Err(format!(
        "Could not locate the bundled Plexus dashboard runtime. Looked for {SERVER_JS_REL_PATH} in: {checked}. Set {RUNTIME_DIR_ENV} to a staged runtime directory."
    ))
}

/// Resolve the Node runtime that runs the standalone dashboard server.
///
/// `PLEXUS_DESKTOP_NODE_BIN` wins. Otherwise Tauri's sidecar is expected next
/// to the main executable (`node` on Unix, `node.exe` on Windows), which is
/// where `bundle.externalBin` places it in both dev builds and packaged apps.
pub fn resolve_node_bin<F>(
    env_override: Option<&Path>,
    exe_dir: Option<&Path>,
    platform: Platform,
    mut is_file: F,
) -> Result<PathBuf, String>
where
    F: FnMut(&Path) -> bool,
{
    if let Some(node_bin) = env_override {
        if is_file(node_bin) {
            return Ok(node_bin.to_path_buf());
        }
        return Err(format!(
            "{NODE_BIN_ENV} points to a missing Node binary: {}",
            node_bin.display()
        ));
    }

    let sidecar_name = node_binary_name(platform);
    match exe_dir {
        Some(dir) => {
            let candidate = dir.join(sidecar_name);
            if is_file(&candidate) {
                Ok(candidate)
            } else {
                Err(format!(
                    "Could not locate the bundled Node runtime. Expected the sidecar at {}. Set {NODE_BIN_ENV} to a Node 20 binary.",
                    candidate.display()
                ))
            }
        }
        None => Err(format!(
            "Could not locate the bundled Node runtime because the current executable directory is unavailable. Set {NODE_BIN_ENV} to a Node 20 binary."
        )),
    }
}

/// Plexus desktop directory, mirroring the Electron shell's Chromium profile
/// location (`~/.config/plexus/desktop`) on every platform.
pub fn default_desktop_dir(home_dir: &Path) -> PathBuf {
    home_dir.join(DESKTOP_DIR_REL_PATH)
}

/// Directory that owns desktop logs. `PLEXUS_DESKTOP_LOG_DIR` overrides the
/// default `~/.config/plexus/desktop`.
pub fn resolve_log_dir(
    env_override: Option<&Path>,
    home_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(dir) = env_override {
        return Ok(dir.to_path_buf());
    }
    match home_dir {
        Some(home) => Ok(default_desktop_dir(home)),
        None => Err(format!(
            "Could not resolve the Plexus desktop directory because the home directory is unavailable. Set {LOG_DIR_ENV} to a writable directory."
        )),
    }
}

pub fn resolve_log_file(log_dir: &Path) -> PathBuf {
    log_dir.join(SERVER_LOG_FILE)
}

/// Raw inputs used to resolve the complete launch configuration.
#[derive(Debug, Default, Clone)]
pub struct LaunchInputs {
    pub args: Vec<String>,
    pub env_runtime_dir: Option<PathBuf>,
    pub env_node_bin: Option<PathBuf>,
    pub env_port: Option<String>,
    pub env_log_dir: Option<PathBuf>,
    pub resource_dir: Option<PathBuf>,
    pub dev_fallback_runtime_dir: Option<PathBuf>,
    pub exe_dir: Option<PathBuf>,
    pub home_dir: Option<PathBuf>,
    pub platform: Option<Platform>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchConfig {
    pub preferred_port: u16,
    pub runtime_dir: PathBuf,
    pub node_bin: PathBuf,
    pub log_dir: PathBuf,
    pub log_file: PathBuf,
}

/// Resolve everything the shell needs before spawning the dashboard server.
pub fn resolve_launch_config<F>(
    inputs: LaunchInputs,
    mut is_file: F,
) -> Result<LaunchConfig, String>
where
    F: FnMut(&Path) -> bool,
{
    let platform = inputs.platform.unwrap_or_else(Platform::current);
    let preferred_port = resolve_preferred_port(&inputs.args, inputs.env_port.as_deref());
    let runtime_dir = resolve_runtime_dir(
        inputs.env_runtime_dir.as_deref(),
        inputs.resource_dir.as_deref(),
        inputs.dev_fallback_runtime_dir.as_deref(),
        &mut is_file,
    )?;
    let node_bin = resolve_node_bin(
        inputs.env_node_bin.as_deref(),
        inputs.exe_dir.as_deref(),
        platform,
        &mut is_file,
    )?;
    let log_dir = resolve_log_dir(inputs.env_log_dir.as_deref(), inputs.home_dir.as_deref())?;
    let log_file = resolve_log_file(&log_dir);

    Ok(LaunchConfig {
        preferred_port,
        runtime_dir,
        node_bin,
        log_dir,
        log_file,
    })
}

/// Environment passed to the standalone Next.js server. The server reads
/// `PORT` and `HOSTNAME`; `NODE_ENV=production` matches the standalone entry.
pub fn server_env(port: u16) -> Vec<(&'static str, String)> {
    vec![
        ("PORT", port.to_string()),
        ("HOSTNAME", DEFAULT_HOST.to_string()),
        ("NODE_ENV", "production".to_string()),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    fn path_set(paths: &[PathBuf]) -> impl FnMut(&Path) -> bool + '_ {
        move |candidate| paths.iter().any(|path| path == candidate)
    }

    #[test]
    fn parses_valid_ports_and_ignores_invalid_values() {
        assert_eq!(parse_port_value("7777"), Some(7777));
        assert_eq!(parse_port_value(" 7800 "), Some(7800));
        assert_eq!(parse_port_value("1"), Some(1));
        assert_eq!(parse_port_value("65535"), Some(65535));
        assert_eq!(parse_port_value("0"), None);
        assert_eq!(parse_port_value("65536"), None);
        assert_eq!(parse_port_value("abc"), None);
        assert_eq!(parse_port_value(""), None);
        assert_eq!(parse_port_value("-1"), None);
        assert_eq!(parse_port_value("1.5"), None);
        assert_eq!(parse_port_value("+80"), None);
    }

    #[test]
    fn preferred_port_defaults_to_plexus_port() {
        assert_eq!(resolve_preferred_port(&[], None), DEFAULT_PORT);
        assert_eq!(DEFAULT_PORT, 7777);
    }

    #[test]
    fn preferred_port_honors_environment_and_flags() {
        assert_eq!(resolve_preferred_port(&[], Some("7800")), 7800);
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port", "7790"]), None),
            7790
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port=7791"]), None),
            7791
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "-p", "7792"]), None),
            7792
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "-p=7793"]), None),
            7793
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port", "7801"]), Some("7800")),
            7801
        );
    }

    #[test]
    fn preferred_port_ignores_invalid_flags_and_unrelated_arguments() {
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--dev"]), None),
            7777
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port", "abc"]), None),
            7777
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port", "0"]), None),
            7777
        );
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "--port", "70000"]), None),
            7777
        );
        assert_eq!(resolve_preferred_port(&[], Some("nope")), 7777);
        // macOS may append a process serial number when launched from Finder.
        assert_eq!(
            resolve_preferred_port(&strings(&["plexus", "-psn_0_12345"]), None),
            7777
        );
        // A valid flag after an invalid one is still honored.
        assert_eq!(
            resolve_preferred_port(
                &strings(&["plexus", "--port", "abc", "--port", "7800"]),
                None
            ),
            7800
        );
    }

    #[test]
    fn runtime_dir_prefers_explicit_override() {
        let override_dir = PathBuf::from("/opt/plexus-runtime");
        let resource_dir = PathBuf::from("/Applications/Plexus.app/Contents/Resources");
        let valid = vec![
            override_dir.join(SERVER_JS_REL_PATH),
            resource_dir.join("plexus").join(SERVER_JS_REL_PATH),
        ];
        let resolved = resolve_runtime_dir(
            Some(&override_dir),
            Some(&resource_dir),
            None,
            path_set(&valid),
        )
        .unwrap();
        assert_eq!(resolved, override_dir);
    }

    #[test]
    fn runtime_dir_errors_when_explicit_override_is_invalid() {
        let override_dir = PathBuf::from("/missing/runtime");
        let resource_dir = PathBuf::from("/Applications/Plexus.app/Contents/Resources");
        let valid = vec![resource_dir.join("plexus").join(SERVER_JS_REL_PATH)];
        let error = resolve_runtime_dir(
            Some(&override_dir),
            Some(&resource_dir),
            None,
            path_set(&valid),
        )
        .unwrap_err();
        assert!(error.contains(RUNTIME_DIR_ENV), "{error}");
        assert!(error.contains("apps/web/server.js"), "{error}");
    }

    #[test]
    fn runtime_dir_uses_packaged_resource_dir() {
        let resource_dir = PathBuf::from("/Applications/Plexus.app/Contents/Resources");
        let expected = resource_dir.join("plexus");
        let valid = vec![expected.join(SERVER_JS_REL_PATH)];
        let resolved =
            resolve_runtime_dir(None, Some(&resource_dir), None, path_set(&valid)).unwrap();
        assert_eq!(resolved, expected);
    }

    #[test]
    fn runtime_dir_falls_back_to_dev_resources_only_when_packaged_dir_is_absent() {
        let resource_dir = PathBuf::from("/tmp/target/debug");
        let dev_fallback = PathBuf::from("/repo/apps/desktop/src-tauri/resources/plexus");
        let valid = vec![dev_fallback.join(SERVER_JS_REL_PATH)];
        let resolved = resolve_runtime_dir(
            None,
            Some(&resource_dir),
            Some(&dev_fallback),
            path_set(&valid),
        )
        .unwrap();
        assert_eq!(resolved, dev_fallback);

        // When the packaged resources exist they always win.
        let packaged = resource_dir.join("plexus");
        let valid = vec![
            packaged.join(SERVER_JS_REL_PATH),
            dev_fallback.join(SERVER_JS_REL_PATH),
        ];
        let resolved = resolve_runtime_dir(
            None,
            Some(&resource_dir),
            Some(&dev_fallback),
            path_set(&valid),
        )
        .unwrap();
        assert_eq!(resolved, packaged);
    }

    #[test]
    fn runtime_dir_reports_all_checked_locations_when_missing() {
        let resource_dir = PathBuf::from("/Applications/Plexus.app/Contents/Resources");
        let error = resolve_runtime_dir(None, Some(&resource_dir), None, |_| false).unwrap_err();
        assert!(
            error.contains("Contents/Resources/plexus/apps/web/server.js"),
            "{error}"
        );
        assert!(error.contains(RUNTIME_DIR_ENV), "{error}");
    }

    #[test]
    fn runtime_dir_fails_cleanly_without_any_candidates() {
        let error = resolve_runtime_dir(None, None, None, |_| false).unwrap_err();
        assert!(
            error.contains("Could not locate the bundled Plexus dashboard runtime"),
            "{error}"
        );
    }

    #[test]
    fn node_bin_prefers_explicit_override() {
        let override_bin = PathBuf::from("/opt/node/bin/node");
        let exe_dir = PathBuf::from("/Applications/Plexus.app/Contents/MacOS");
        let valid = vec![override_bin.clone(), exe_dir.join("node")];
        let resolved = resolve_node_bin(
            Some(&override_bin),
            Some(&exe_dir),
            Platform::MacOs,
            path_set(&valid),
        )
        .unwrap();
        assert_eq!(resolved, override_bin);
    }

    #[test]
    fn node_bin_errors_when_explicit_override_is_missing() {
        let override_bin = PathBuf::from("/opt/node/bin/missing-node");
        let exe_dir = PathBuf::from("/Applications/Plexus.app/Contents/MacOS");
        let valid = vec![exe_dir.join("node")];
        let error = resolve_node_bin(
            Some(&override_bin),
            Some(&exe_dir),
            Platform::MacOs,
            path_set(&valid),
        )
        .unwrap_err();
        assert!(error.contains(NODE_BIN_ENV), "{error}");
        assert!(error.contains("/opt/node/bin/missing-node"), "{error}");
    }

    #[test]
    fn node_bin_resolves_sidecar_next_to_executable() {
        let exe_dir = PathBuf::from("/Applications/Plexus.app/Contents/MacOS");
        let expected = exe_dir.join("node");
        let valid = vec![expected.clone()];
        let resolved =
            resolve_node_bin(None, Some(&exe_dir), Platform::MacOs, path_set(&valid)).unwrap();
        assert_eq!(resolved, expected);
    }

    #[test]
    fn node_bin_uses_exe_suffix_on_windows() {
        let exe_dir = PathBuf::from("C:\\Program Files\\Plexus");
        let expected = exe_dir.join("node.exe");
        let valid = vec![expected.clone()];
        let resolved =
            resolve_node_bin(None, Some(&exe_dir), Platform::Windows, path_set(&valid)).unwrap();
        assert_eq!(resolved, expected);
    }

    #[test]
    fn node_bin_reports_missing_sidecar_with_actionable_hint() {
        let exe_dir = PathBuf::from("/Applications/Plexus.app/Contents/MacOS");
        let error = resolve_node_bin(None, Some(&exe_dir), Platform::MacOs, |_| false).unwrap_err();
        assert!(error.contains("Contents/MacOS/node"), "{error}");
        assert!(error.contains(NODE_BIN_ENV), "{error}");

        let error = resolve_node_bin(None, None, Platform::MacOs, |_| false).unwrap_err();
        assert!(error.contains(NODE_BIN_ENV), "{error}");
    }

    #[test]
    fn node_binary_name_matches_platform() {
        assert_eq!(node_binary_name(Platform::MacOs), "node");
        assert_eq!(node_binary_name(Platform::Linux), "node");
        assert_eq!(node_binary_name(Platform::Other), "node");
        assert_eq!(node_binary_name(Platform::Windows), "node.exe");
    }

    #[test]
    fn log_dir_mirrors_plexus_desktop_config_root() {
        let home = PathBuf::from("/home/ada");
        assert_eq!(
            resolve_log_dir(None, Some(&home)).unwrap(),
            PathBuf::from("/home/ada/.config/plexus/desktop")
        );
        assert_eq!(
            resolve_log_file(&PathBuf::from("/home/ada/.config/plexus/desktop")),
            PathBuf::from("/home/ada/.config/plexus/desktop/server.log")
        );
    }

    #[test]
    fn log_dir_override_wins_and_missing_home_is_actionable() {
        let override_dir = PathBuf::from("/tmp/plexus-logs");
        assert_eq!(
            resolve_log_dir(Some(&override_dir), None).unwrap(),
            override_dir
        );
        let error = resolve_log_dir(None, None).unwrap_err();
        assert!(error.contains(LOG_DIR_ENV), "{error}");
    }

    #[test]
    fn launch_config_combines_all_inputs() {
        let runtime_dir = PathBuf::from("/staged/plexus");
        let node_bin = PathBuf::from("/staged/node");
        let home = PathBuf::from("/home/ada");
        let valid = vec![runtime_dir.join(SERVER_JS_REL_PATH), node_bin.clone()];
        let config = resolve_launch_config(
            LaunchInputs {
                args: strings(&["plexus", "--port", "7801"]),
                env_runtime_dir: Some(runtime_dir.clone()),
                env_node_bin: Some(node_bin.clone()),
                env_port: Some("7799".to_string()),
                env_log_dir: None,
                resource_dir: None,
                dev_fallback_runtime_dir: None,
                exe_dir: None,
                home_dir: Some(home),
                platform: Some(Platform::MacOs),
            },
            path_set(&valid),
        )
        .unwrap();

        assert_eq!(config.preferred_port, 7801);
        assert_eq!(config.runtime_dir, runtime_dir);
        assert_eq!(config.node_bin, node_bin);
        assert_eq!(
            config.log_dir,
            PathBuf::from("/home/ada/.config/plexus/desktop")
        );
        assert_eq!(
            config.log_file,
            PathBuf::from("/home/ada/.config/plexus/desktop/server.log")
        );
    }

    #[test]
    fn launch_config_falls_back_to_sidecar_and_resource_dir() {
        let resource_dir = PathBuf::from("/Applications/Plexus.app/Contents/Resources");
        let runtime_dir = resource_dir.join("plexus");
        let exe_dir = PathBuf::from("/Applications/Plexus.app/Contents/MacOS");
        let valid = vec![runtime_dir.join(SERVER_JS_REL_PATH), exe_dir.join("node")];
        let config = resolve_launch_config(
            LaunchInputs {
                args: strings(&["plexus"]),
                resource_dir: Some(resource_dir),
                exe_dir: Some(exe_dir),
                home_dir: Some(PathBuf::from("/home/ada")),
                platform: Some(Platform::MacOs),
                ..LaunchInputs::default()
            },
            path_set(&valid),
        )
        .unwrap();
        assert_eq!(config.preferred_port, DEFAULT_PORT);
        assert_eq!(config.runtime_dir, runtime_dir);
        assert_eq!(
            config.node_bin,
            PathBuf::from("/Applications/Plexus.app/Contents/MacOS/node")
        );
    }

    #[test]
    fn server_env_binds_loopback_and_production_mode() {
        let env = server_env(7781);
        assert!(env.contains(&("PORT", "7781".to_string())));
        assert!(env.contains(&("HOSTNAME", "127.0.0.1".to_string())));
        assert!(env.contains(&("NODE_ENV", "production".to_string())));
    }

    #[test]
    fn platform_parsing_matches_target_names() {
        assert_eq!(Platform::from_os_str("macos"), Platform::MacOs);
        assert_eq!(Platform::from_os_str("darwin"), Platform::MacOs);
        assert_eq!(Platform::from_os_str("windows"), Platform::Windows);
        assert_eq!(Platform::from_os_str("win32"), Platform::Windows);
        assert_eq!(Platform::from_os_str("linux"), Platform::Linux);
        assert_eq!(Platform::from_os_str("freebsd"), Platform::Other);
    }
}
