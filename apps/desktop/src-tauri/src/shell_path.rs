//! Restore the user's login-shell `PATH` for GUI launches.
//!
//! macOS apps started from Finder inherit launchd's minimal environment
//! (`PATH=/usr/bin:/bin:/usr/sbin:/sbin`) rather than the user's interactive
//! shell PATH. Plexus detects CLI-installed agents by looking for their
//! executables on `PATH`, so the desktop shell resolves the login-shell PATH
//! here before starting the bundled Node sidecar.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LOGIN_PATH_TIMEOUT: Duration = Duration::from_secs(3);
const START_MARKER: &str = "__PLEXUS_LOGIN_PATH_START__";
const END_MARKER: &str = "__PLEXUS_LOGIN_PATH_END__";

static PROBE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Resolve the user's interactive login-shell `PATH` and merge it with the
/// `PATH` inherited by the app. Returns `None` when the shell cannot be
/// resolved; callers then keep the inherited environment.
pub fn login_shell_path() -> Option<String> {
    if cfg!(windows) {
        return None;
    }
    let shell = login_shell();
    let inherited = std::env::var("PATH").ok();
    resolve_login_shell_path(&shell, inherited.as_deref(), LOGIN_PATH_TIMEOUT)
}

fn login_shell() -> OsString {
    std::env::var_os("SHELL")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                OsString::from("/bin/zsh")
            } else {
                OsString::from("/bin/sh")
            }
        })
}

fn resolve_login_shell_path(
    shell: &OsStr,
    inherited_path: Option<&str>,
    timeout: Duration,
) -> Option<String> {
    let login_path = probe_login_path(shell, timeout)?;
    Some(merge_paths(&login_path, inherited_path))
}

fn login_path_probe_command() -> String {
    format!("printf '{START_MARKER}'; /usr/bin/printenv PATH; printf '{END_MARKER}'")
}

fn probe_login_path(shell: &OsStr, timeout: Duration) -> Option<String> {
    // Redirect to a file rather than a pipe: a user's shell rc can leave
    // background children running, and an inherited live stdout pipe would
    // otherwise keep us from reading the probe result.
    let (probe, stdout) = TempProbeFile::create()?;
    let command = login_path_probe_command();
    let mut child = Command::new(shell)
        .args(["-i", "-l", "-c", command.as_str()])
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let deadline = Instant::now() + timeout;
    let exited = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(10));
            }
            _ => break false,
        }
    };
    if !exited {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }

    extract_marked_path(&probe.read())
}

fn extract_marked_path(output: &str) -> Option<String> {
    let start = output.find(START_MARKER)?;
    let rest = &output[start + START_MARKER.len()..];
    let end = rest.find(END_MARKER)?;
    let path = &rest[..end];
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

/// Restore the shell entries first so a Finder-launched app resolves tools the
/// same way a terminal would, then keep any inherited entries the shell did not
/// export. Empty and duplicate entries are dropped.
fn merge_paths(login_path: &str, inherited_path: Option<&str>) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for entry in login_path
        .split(':')
        .chain(inherited_path.unwrap_or_default().split(':'))
    {
        if entry.is_empty() || parts.contains(&entry) {
            continue;
        }
        parts.push(entry);
    }
    parts.join(":")
}

fn unique_probe_path() -> PathBuf {
    let counter = PROBE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!(
        "plexus-login-path-{}-{counter}-{nanos}.tmp",
        std::process::id()
    ))
}

struct TempProbeFile {
    path: PathBuf,
}

impl TempProbeFile {
    fn create() -> Option<(Self, File)> {
        for _ in 0..8 {
            let path = unique_probe_path();
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match options.open(&path) {
                Ok(file) => return Some((Self { path }, file)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return None,
            }
        }
        None
    }

    fn read(&self) -> String {
        fs::read(&self.path)
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default()
    }
}

impl Drop for TempProbeFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    #[test]
    fn merges_login_and_inherited_paths_with_login_precedence() {
        assert_eq!(
            merge_paths("/opt/homebrew/bin:/usr/bin", Some("/usr/bin:/bin")),
            "/opt/homebrew/bin:/usr/bin:/bin"
        );
        assert_eq!(merge_paths("/usr/bin:/", None), "/usr/bin:/");
        assert_eq!(merge_paths("", Some("/usr/bin")), "/usr/bin");
        assert_eq!(merge_paths("/a::/a:/b", Some("/b:/c")), "/a:/b:/c");
    }

    #[test]
    fn extracts_the_path_between_markers_and_ignores_shell_noise() {
        let output = format!(
            "pyenv: noisy startup line\n{START_MARKER}/fake/bin:/usr/bin{END_MARKER}\ntrailing\n"
        );
        assert_eq!(
            extract_marked_path(&output).as_deref(),
            Some("/fake/bin:/usr/bin")
        );
        assert_eq!(extract_marked_path("no markers here"), None);
        assert_eq!(
            extract_marked_path(&format!("{START_MARKER}{END_MARKER}")),
            None
        );
        assert_eq!(extract_marked_path(START_MARKER), None);
    }

    #[cfg(unix)]
    fn write_fake_shell(body: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;

        let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "plexus-shell-path-test-{}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create fake shell dir");
        let shell = dir.join("fake-shell.sh");
        fs::write(&shell, format!("#!/bin/sh\n{body}\n")).expect("write fake shell");
        let mut permissions = fs::metadata(&shell).expect("stat fake shell").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&shell, permissions).expect("chmod fake shell");
        (dir, shell)
    }

    #[cfg(unix)]
    #[test]
    fn resolves_a_login_path_through_the_shell() {
        let (dir, shell) = write_fake_shell(&format!(
            "printf '{START_MARKER}/fake/bin:/shared/bin{END_MARKER}'"
        ));
        let resolved = resolve_login_shell_path(
            shell.as_os_str(),
            Some("/usr/bin:/shared/bin"),
            Duration::from_secs(2),
        );
        assert_eq!(resolved.as_deref(), Some("/fake/bin:/shared/bin:/usr/bin"));
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn times_out_a_hanging_login_shell() {
        let (dir, shell) = write_fake_shell("exec sleep 5");
        let started = Instant::now();
        let resolved = resolve_login_shell_path(shell.as_os_str(), None, Duration::from_millis(50));
        assert!(resolved.is_none());
        assert!(started.elapsed() < Duration::from_secs(2));
        let _ = fs::remove_dir_all(dir);
    }
}
