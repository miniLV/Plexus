//! Dashboard-server lifecycle: port selection, Node sidecar spawn, readiness
//! probing, log capture, reuse of an existing Plexus server, and process-tree
//! termination.
//!
//! The Tauri shell spawns the bundled Next.js standalone entry directly
//! (`<runtime>/apps/web/server.js`) through the bundled Node sidecar instead of
//! going through the CLI. An existing Plexus server found during the port scan
//! is reused and deliberately left running on quit.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use crate::config::{
    server_env, LaunchConfig, MAX_PORT_ATTEMPTS, MAX_START_ATTEMPTS, SERVER_JS_REL_PATH,
};
use crate::probe::{
    build_server_url, find_ephemeral_port, inspect_port, probe_plexus_server, select_server_port,
    PortAction, DEFAULT_POLL_INTERVAL, DEFAULT_PROBE_TIMEOUT, DEFAULT_READINESS_PROBE_TIMEOUT,
    DEFAULT_READINESS_TIMEOUT,
};
use crate::shell_path::login_shell_path;

pub const GRACE_TIMEOUT: Duration = Duration::from_millis(3_000);
pub const KILL_TIMEOUT: Duration = Duration::from_millis(2_000);
const LOG_BUFFER_LIMIT: usize = 8_000;
const LOG_EXCERPT_LIMIT: usize = 4_000;
const EXIT_LOG_DRAIN_DELAY: Duration = Duration::from_millis(80);

/// Launch spec for the standalone dashboard server process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerLaunch {
    pub command: PathBuf,
    pub args: Vec<PathBuf>,
    pub envs: Vec<(&'static str, String)>,
    pub cwd: PathBuf,
    pub log_file: PathBuf,
}

/// Build the Node launch spec for one dashboard port.
pub fn build_server_launch(config: &LaunchConfig, port: u16) -> ServerLaunch {
    ServerLaunch {
        command: config.node_bin.clone(),
        args: vec![config.runtime_dir.join(SERVER_JS_REL_PATH)],
        envs: server_env(port),
        cwd: config.runtime_dir.clone(),
        log_file: config.log_file.clone(),
    }
}

/// Bounded tail buffer of server output, used when the log file cannot be read.
#[derive(Debug, Default)]
pub struct LogBuffer {
    content: String,
}

impl LogBuffer {
    pub fn push_str(&mut self, chunk: &str) {
        self.content.push_str(chunk);
        if self.content.len() > LOG_BUFFER_LIMIT {
            let mut cut = self.content.len() - LOG_BUFFER_LIMIT;
            while cut < self.content.len() && !self.content.is_char_boundary(cut) {
                cut += 1;
            }
            self.content.drain(..cut);
        }
    }

    pub fn snapshot(&self) -> &str {
        &self.content
    }
}

fn lock_state<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Read the tail of a log file, bounded so a huge log cannot blow up an error
/// dialog. Non-UTF-8 bytes are replaced lossily.
pub fn read_log_tail(path: &Path, limit: usize) -> String {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(_) => return String::new(),
    };
    let max_bytes = 2 * 1024 * 1024;
    let slice = if bytes.len() > max_bytes {
        &bytes[bytes.len() - max_bytes..]
    } else {
        &bytes[..]
    };
    let text = String::from_utf8_lossy(slice);
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= limit {
        text.into_owned()
    } else {
        chars[chars.len() - limit..].iter().collect()
    }
}

/// Format a startup failure with the log path and a server-output excerpt.
pub fn format_startup_failure(summary: &str, log_path: &Path, excerpt: &str) -> String {
    let excerpt = excerpt.trim();
    let mut message = format!("{summary}\n\nLog file: {}", log_path.display());
    if !excerpt.is_empty() {
        message.push_str("\n\n--- server output ---\n");
        message.push_str(excerpt);
    }
    message
}

/// Whether server output indicates the chosen port was taken between selection
/// and bind, which is worth retrying on the next port.
pub fn is_address_in_use(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("eaddrinuse")
        || lower.contains("address already in use")
        || (lower.contains("port") && lower.contains("is in use"))
}

#[cfg(unix)]
fn send_group_signal(pid: u32, signal: i32) -> bool {
    // SAFETY: `kill` is a plain libc syscall with integer arguments. A negative
    // pid targets the process group whose leader is our child (we spawn with
    // `process_group(0)`), so the Next.js server and any workers it forks are
    // signalled together.
    unsafe { libc::kill(-(pid as i32), signal) == 0 }
}

#[cfg(unix)]
fn process_group_alive(pid: u32) -> bool {
    let result = unsafe { libc::kill(-(pid as i32), 0) };
    if result == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(all(unix, test))]
fn process_alive(pid: u32) -> bool {
    let result = unsafe { libc::kill(pid as i32, 0) };
    if result == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
fn taskkill_tree(pid: u32) -> bool {
    Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn status_detail(status: ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(code) = status.code() {
            return format!("exit code {code}");
        }
        if let Some(signal) = status.signal() {
            return format!("signal {signal}");
        }
    }
    status
        .code()
        .map(|code| format!("exit code {code}"))
        .unwrap_or_else(|| status.to_string())
}

/// A spawned Node dashboard server owned by this app instance.
///
/// Dropping a live `ManagedServer` hard-kills its process group as a safety net
/// against orphaned servers on unexpected exit paths.
pub struct ManagedServer {
    child: Child,
    pid: u32,
    log_path: PathBuf,
    log_buffer: Arc<Mutex<LogBuffer>>,
    reaped: bool,
    terminated: bool,
}

impl ManagedServer {
    /// Spawn the server with piped stdout/stderr diverted to the Plexus log.
    pub fn spawn(launch: &ServerLaunch) -> Result<Self, String> {
        if let Some(parent) = launch.log_file.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "Could not create the Plexus desktop log directory {}: {error}",
                    parent.display()
                )
            })?;
        }

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&launch.log_file)
            .map_err(|error| {
                format!(
                    "Could not open the Plexus server log at {}: {error}",
                    launch.log_file.display()
                )
            })?;
        let mut header = format!(
            "[plexus] starting Plexus dashboard server: {} {}\n[plexus] working directory: {}\n",
            launch.command.display(),
            launch
                .args
                .iter()
                .map(|arg| arg.display().to_string())
                .collect::<Vec<_>>()
                .join(" "),
            launch.cwd.display()
        );
        if let Some((_, path)) = launch.envs.iter().find(|(key, _)| *key == "PATH") {
            header.push_str(&format!(
                "[plexus] restored login-shell PATH for agent detection ({} entries)\n",
                path.split(':').count()
            ));
        }
        let _ = file.write_all(header.as_bytes());

        let mut command = Command::new(&launch.command);
        command
            .args(&launch.args)
            .current_dir(&launch.cwd)
            .envs(
                launch
                    .envs
                    .iter()
                    .map(|(key, value)| (*key, value.as_str())),
            )
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // Own process group so SIGTERM/SIGKILL reaches the server and any
            // children it spawns, and so our own group is never signalled.
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn().map_err(|error| {
            let message = format!(
                "Could not launch the Plexus server process ({}): {error}",
                launch.command.display()
            );
            format_startup_failure(&message, &launch.log_file, "")
        })?;
        let pid = child.id();

        let log_file = Arc::new(Mutex::new(file));
        let log_buffer = Arc::new(Mutex::new(LogBuffer::default()));
        if let Some(stdout) = child.stdout.take() {
            spawn_log_reader(stdout, Arc::clone(&log_file), Arc::clone(&log_buffer));
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_reader(stderr, Arc::clone(&log_file), Arc::clone(&log_buffer));
        }

        Ok(Self {
            child,
            pid,
            log_path: launch.log_file.clone(),
            log_buffer,
            reaped: false,
            terminated: false,
        })
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn log_path(&self) -> &Path {
        &self.log_path
    }

    /// Reap and report an exit without blocking; `None` while the child runs.
    pub fn try_wait_status(&mut self) -> Option<ExitStatus> {
        if self.reaped || self.terminated {
            return None;
        }
        match self.child.try_wait() {
            Ok(Some(status)) => {
                self.reaped = true;
                Some(status)
            }
            _ => None,
        }
    }

    /// Whether the server process is still running.
    pub fn is_alive(&mut self) -> bool {
        if self.reaped || self.terminated {
            return false;
        }
        match self.child.try_wait() {
            Ok(Some(_)) => {
                self.reaped = true;
                false
            }
            Ok(None) => true,
            Err(_) => false,
        }
    }

    fn send_signal(&mut self, signal: i32) {
        #[cfg(unix)]
        {
            if !send_group_signal(self.pid, signal) && !self.reaped {
                let _ = self.child.kill();
            }
        }
        #[cfg(not(unix))]
        {
            let _ = signal;
            if !self.reaped {
                let _ = self.child.kill();
            }
        }
    }

    #[cfg(unix)]
    fn wait_for_termination(&mut self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if !self.reaped {
                if let Ok(Some(_)) = self.child.try_wait() {
                    self.reaped = true;
                }
            }
            let group_gone = !process_group_alive(self.pid);
            if self.reaped && group_gone {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(25));
        }
    }

    /// Terminate the server process tree: SIGTERM to the group, wait for a
    /// graceful exit, then SIGKILL the group. On Windows, `taskkill /T /F`
    /// walks the tree first. Idempotent.
    pub fn terminate(&mut self) {
        if self.terminated {
            return;
        }
        self.terminated = true;

        #[cfg(unix)]
        {
            if !self.reaped || process_group_alive(self.pid) {
                self.send_signal(libc::SIGTERM);
                if !self.wait_for_termination(GRACE_TIMEOUT) {
                    self.send_signal(libc::SIGKILL);
                    let _ = self.wait_for_termination(KILL_TIMEOUT);
                }
            }
            if !self.reaped {
                if let Ok(Some(_)) = self.child.try_wait() {
                    self.reaped = true;
                }
            }
        }

        #[cfg(windows)]
        {
            let _ = taskkill_tree(self.pid);
            let deadline = Instant::now() + KILL_TIMEOUT;
            while Instant::now() < deadline {
                if let Ok(Some(_)) = self.child.try_wait() {
                    self.reaped = true;
                    break;
                }
                thread::sleep(Duration::from_millis(25));
            }
            if !self.reaped {
                let _ = self.child.kill();
                if let Ok(Some(_)) = self.child.try_wait() {
                    self.reaped = true;
                }
            }
        }

        #[cfg(not(any(unix, windows)))]
        {
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
    }
}

impl Drop for ManagedServer {
    fn drop(&mut self) {
        if self.terminated {
            return;
        }
        self.terminated = true;
        #[cfg(unix)]
        {
            let _ = send_group_signal(self.pid, libc::SIGKILL);
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
        #[cfg(windows)]
        {
            let _ = taskkill_tree(self.pid);
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
        #[cfg(not(any(unix, windows)))]
        {
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
    }
}

fn spawn_log_reader<R: Read + Send + 'static>(
    mut reader: R,
    log_file: Arc<Mutex<File>>,
    log_buffer: Arc<Mutex<LogBuffer>>,
) {
    thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    let chunk = String::from_utf8_lossy(&buffer[..read]);
                    {
                        let mut file = lock_state(&log_file);
                        let _ = file.write_all(chunk.as_bytes());
                    }
                    {
                        let mut log = lock_state(&log_buffer);
                        log.push_str(&chunk);
                    }
                }
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });
}

fn terminate_managed(managed: &Arc<Mutex<ManagedServer>>) {
    let mut server = lock_state(managed);
    server.terminate();
}

fn managed_log_excerpt(managed: &Arc<Mutex<ManagedServer>>) -> String {
    let (log_path, fallback) = {
        let server = lock_state(managed);
        let log_path = server.log_path.clone();
        let fallback = lock_state(&server.log_buffer).snapshot().to_string();
        (log_path, fallback)
    };
    let from_file = read_log_tail(&log_path, LOG_EXCERPT_LIMIT);
    if from_file.trim().is_empty() {
        fallback
    } else {
        from_file
    }
}

fn managed_log_path(managed: &Arc<Mutex<ManagedServer>>) -> PathBuf {
    lock_state(managed).log_path.clone()
}

fn exit_failure(
    managed: &Arc<Mutex<ManagedServer>>,
    base_url: &str,
    status: ExitStatus,
) -> (String, bool) {
    // Give the stdout/stderr reader threads a moment to drain the final lines
    // into the log before building the error excerpt.
    thread::sleep(EXIT_LOG_DRAIN_DELAY);
    let log_path = managed_log_path(managed);
    let excerpt = managed_log_excerpt(managed);
    let summary = format!(
        "Plexus dashboard server exited before it became ready ({}) at {base_url}.",
        status_detail(status)
    );
    let retryable = is_address_in_use(&excerpt);
    (
        format_startup_failure(&summary, &log_path, &excerpt),
        retryable,
    )
}

#[derive(Debug)]
enum WaitOutcome {
    Ready,
    Cancelled,
    Failed { message: String, retryable: bool },
}

fn wait_until_ready<F>(
    managed: &Arc<Mutex<ManagedServer>>,
    host: &str,
    port: u16,
    readiness_timeout: Duration,
    poll_interval: Duration,
    cancelled: &F,
) -> WaitOutcome
where
    F: Fn() -> bool,
{
    let base_url = build_server_url(host, port);
    let deadline = Instant::now() + readiness_timeout;

    loop {
        if cancelled() {
            return WaitOutcome::Cancelled;
        }
        // Bind the guard in its own statement: an `if let` scrutinee would keep
        // the mutex locked across the failure path, which re-locks the server.
        let exited = lock_state(managed).try_wait_status();
        if let Some(status) = exited {
            let (message, retryable) = exit_failure(managed, &base_url, status);
            return WaitOutcome::Failed { message, retryable };
        }

        let now = Instant::now();
        if now >= deadline {
            return timeout_failure(managed, &base_url, readiness_timeout);
        }
        let remaining = deadline.saturating_duration_since(now);
        let probe_timeout =
            DEFAULT_READINESS_PROBE_TIMEOUT.min(remaining.max(Duration::from_millis(1)));
        let healthy = probe_plexus_server(host, port, probe_timeout);

        if cancelled() {
            return WaitOutcome::Cancelled;
        }
        let exited = lock_state(managed).try_wait_status();
        if let Some(status) = exited {
            let (message, retryable) = exit_failure(managed, &base_url, status);
            return WaitOutcome::Failed { message, retryable };
        }
        if healthy {
            return WaitOutcome::Ready;
        }

        let now = Instant::now();
        if now >= deadline {
            return timeout_failure(managed, &base_url, readiness_timeout);
        }
        thread::sleep(poll_interval.min(deadline.saturating_duration_since(now)));
    }
}

fn timeout_failure(
    managed: &Arc<Mutex<ManagedServer>>,
    base_url: &str,
    readiness_timeout: Duration,
) -> WaitOutcome {
    terminate_managed(managed);
    let log_path = managed_log_path(managed);
    let excerpt = managed_log_excerpt(managed);
    let summary = format!(
        "Timed out waiting for the Plexus dashboard at {base_url} after {}ms.",
        readiness_timeout.as_millis()
    );
    WaitOutcome::Failed {
        message: format_startup_failure(&summary, &log_path, &excerpt),
        retryable: false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningServerInfo {
    pub base_url: String,
    pub port: u16,
    pub reused: bool,
}

#[derive(Debug)]
pub enum EnsureError {
    /// Quit was requested while the server was starting; no error should be shown.
    Cancelled,
    Failed(String),
}

struct RunningServer {
    info: RunningServerInfo,
    managed: Option<Arc<Mutex<ManagedServer>>>,
}

#[derive(Default)]
struct ServerState {
    running: Option<RunningServer>,
    starting: Option<Arc<Mutex<ManagedServer>>>,
}

/// Owns at most one app-level dashboard server.
///
/// `ensure()` reuses an existing Plexus server when the scan finds one;
/// otherwise it spawns the bundled standalone server on the first free port.
/// `stop()` kills an owned server process tree and leaves a reused server alone.
pub struct ServerManager {
    host: String,
    state: Mutex<ServerState>,
    resolve_login_path: bool,
    login_path: OnceLock<Option<String>>,
}

impl ServerManager {
    pub fn new(host: &str) -> Self {
        Self {
            host: host.to_string(),
            state: Mutex::new(ServerState::default()),
            resolve_login_path: false,
            login_path: OnceLock::new(),
        }
    }

    /// Restore the user's interactive login-shell `PATH` for the owned Node
    /// sidecar. Finder-launched macOS apps inherit launchd's minimal `PATH`,
    /// which hides CLI-installed agents from the dashboard's detection.
    pub fn with_login_shell_path(mut self) -> Self {
        self.resolve_login_path = true;
        self
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    fn apply_login_path(&self, mut launch: ServerLaunch) -> ServerLaunch {
        if !self.resolve_login_path {
            return launch;
        }
        let path = self.login_path.get_or_init(|| {
            let resolved = login_shell_path();
            #[cfg(unix)]
            match &resolved {
                Some(path) => eprintln!(
                    "[plexus] restored login-shell PATH for agent detection ({} entries)",
                    path.split(':').count()
                ),
                None => eprintln!(
                    "[plexus] could not resolve login-shell PATH; using the inherited PATH for agent detection"
                ),
            }
            resolved
        });
        if let Some(path) = path {
            match launch.envs.iter_mut().find(|(key, _)| *key == "PATH") {
                Some((_, value)) => *value = path.clone(),
                None => launch.envs.push(("PATH", path.clone())),
            }
        }
        launch
    }

    /// Ensure a Plexus dashboard server is running and return its base URL.
    pub fn ensure<F>(
        &self,
        config: &LaunchConfig,
        cancelled: &F,
    ) -> Result<RunningServerInfo, EnsureError>
    where
        F: Fn() -> bool,
    {
        if cancelled() {
            return Err(EnsureError::Cancelled);
        }

        // Reuse a previously established server when it is still usable.
        let stale = {
            let mut state = lock_state(&self.state);
            let usable = match state.running.as_ref() {
                Some(running) => match running.managed.as_ref() {
                    Some(managed) => lock_state(managed).is_alive(),
                    // A reused external server is not owned or monitored here.
                    None => true,
                },
                None => false,
            };
            if usable {
                return Ok(state
                    .running
                    .as_ref()
                    .expect("usable running server")
                    .info
                    .clone());
            }
            state.running.take()
        };
        if let Some(stale) = stale {
            if let Some(managed) = stale.managed {
                terminate_managed(&managed);
            }
        }

        for attempt in 1..=MAX_START_ATTEMPTS {
            if cancelled() {
                return Err(EnsureError::Cancelled);
            }
            let selection = select_server_port(
                config.preferred_port,
                MAX_PORT_ATTEMPTS,
                |port| inspect_port(&self.host, port, DEFAULT_PROBE_TIMEOUT),
                || find_ephemeral_port(&self.host),
            )
            .map_err(EnsureError::Failed)?;
            if cancelled() {
                return Err(EnsureError::Cancelled);
            }

            let base_url = build_server_url(&self.host, selection.port);
            if selection.action == PortAction::Reuse {
                let info = RunningServerInfo {
                    base_url,
                    port: selection.port,
                    reused: true,
                };
                let mut state = lock_state(&self.state);
                if cancelled() {
                    return Err(EnsureError::Cancelled);
                }
                state.running = Some(RunningServer {
                    info: info.clone(),
                    managed: None,
                });
                return Ok(info);
            }

            let launch = self.apply_login_path(build_server_launch(config, selection.port));
            let managed = match ManagedServer::spawn(&launch) {
                Ok(managed) => Arc::new(Mutex::new(managed)),
                Err(message) => return Err(EnsureError::Failed(message)),
            };

            {
                let mut state = lock_state(&self.state);
                if cancelled() {
                    drop(state);
                    terminate_managed(&managed);
                    return Err(EnsureError::Cancelled);
                }
                state.starting = Some(Arc::clone(&managed));
            }

            let outcome = wait_until_ready(
                &managed,
                &self.host,
                selection.port,
                DEFAULT_READINESS_TIMEOUT,
                DEFAULT_POLL_INTERVAL,
                cancelled,
            );

            {
                let mut state = lock_state(&self.state);
                state.starting = None;
            }

            match outcome {
                WaitOutcome::Ready => {
                    let mut state = lock_state(&self.state);
                    if cancelled() {
                        drop(state);
                        terminate_managed(&managed);
                        return Err(EnsureError::Cancelled);
                    }
                    let info = RunningServerInfo {
                        base_url,
                        port: selection.port,
                        reused: false,
                    };
                    state.running = Some(RunningServer {
                        info: info.clone(),
                        managed: Some(managed),
                    });
                    return Ok(info);
                }
                WaitOutcome::Cancelled => {
                    terminate_managed(&managed);
                    return Err(EnsureError::Cancelled);
                }
                WaitOutcome::Failed { message, retryable } => {
                    terminate_managed(&managed);
                    if retryable && attempt < MAX_START_ATTEMPTS {
                        continue;
                    }
                    return Err(EnsureError::Failed(message));
                }
            }
        }

        Err(EnsureError::Failed(
            "Could not start the Plexus dashboard server.".to_string(),
        ))
    }

    /// Stop an owned dashboard server. A reused external server is never touched.
    pub fn stop(&self) {
        let (running, starting) = {
            let mut state = lock_state(&self.state);
            (state.running.take(), state.starting.take())
        };
        if let Some(running) = running {
            if let Some(managed) = running.managed {
                terminate_managed(&managed);
            }
        }
        if let Some(managed) = starting {
            terminate_managed(&managed);
        }
    }
}

impl Drop for ServerManager {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{resolve_log_file, Platform, DEFAULT_HOST, DEFAULT_PORT};
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::thread;

    static TEST_COUNTER: AtomicU32 = AtomicU32::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir().join(format!(
                "plexus-tauri-test-{}-{}-{}",
                std::process::id(),
                label,
                id
            ));
            fs::create_dir_all(&path).expect("create temp test dir");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn test_config(temp: &TempDir, script: &str, preferred_port: u16) -> LaunchConfig {
        let runtime_dir = temp.path.join("runtime");
        let server_dir = runtime_dir.join("apps/web");
        fs::create_dir_all(&server_dir).expect("create fake runtime");
        let script_path = server_dir.join("server.js");
        fs::write(&script_path, script).expect("write fake server script");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(&script_path)
                .expect("stat script")
                .permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&script_path, permissions).expect("chmod script");
        }
        let log_dir = temp.path.join("desktop");
        let log_file = resolve_log_file(&log_dir);
        LaunchConfig {
            preferred_port,
            runtime_dir,
            node_bin: PathBuf::from("/bin/sh"),
            log_dir,
            log_file,
        }
    }

    fn unused_port() -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind temp listener");
        let port = listener.local_addr().expect("temp listener addr").port();
        drop(listener);
        port
    }

    #[cfg(unix)]
    fn wait_until<F: Fn() -> bool>(timeout: Duration, predicate: F) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if predicate() {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        predicate()
    }

    #[test]
    fn server_launch_uses_bundled_server_js_sidecar_env_and_cwd() {
        let temp = TempDir::new("launch");
        let config = test_config(&temp, "exit 0", 7788);
        let launch = build_server_launch(&config, 7790);
        assert_eq!(launch.command, PathBuf::from("/bin/sh"));
        assert_eq!(
            launch.args,
            vec![config.runtime_dir.join("apps/web/server.js")]
        );
        assert_eq!(launch.cwd, config.runtime_dir);
        assert_eq!(launch.log_file, config.log_file);
        assert!(launch.envs.contains(&("PORT", "7790".to_string())));
        assert!(launch.envs.contains(&("HOSTNAME", "127.0.0.1".to_string())));
        assert!(launch
            .envs
            .contains(&("NODE_ENV", "production".to_string())));
        assert_eq!(launch.envs.len(), 3);
    }

    #[test]
    fn owned_server_launch_passes_the_restored_login_path_to_the_sidecar() {
        let temp = TempDir::new("login-path");
        let config = test_config(&temp, "exit 0", 7788);
        let manager = ServerManager::new(DEFAULT_HOST).with_login_shell_path();
        manager
            .login_path
            .set(Some("/opt/homebrew/bin:/usr/bin".to_string()))
            .expect("seed login path");

        let launch = manager.apply_login_path(build_server_launch(&config, 7790));

        assert!(launch
            .envs
            .contains(&("PATH", "/opt/homebrew/bin:/usr/bin".to_string())));
        assert_eq!(
            launch.envs.iter().filter(|(key, _)| *key == "PATH").count(),
            1
        );
    }

    #[test]
    fn default_server_launch_keeps_the_inherited_path() {
        let temp = TempDir::new("inherited-path");
        let config = test_config(&temp, "exit 0", 7788);
        let manager = ServerManager::new(DEFAULT_HOST);

        let launch = manager.apply_login_path(build_server_launch(&config, 7790));

        assert!(launch.envs.iter().all(|(key, _)| *key != "PATH"));
        assert_eq!(launch.envs.len(), 3);
    }

    #[test]
    fn startup_failure_message_includes_log_path_and_excerpt() {
        let message = format_startup_failure(
            "Plexus dashboard server exited before it became ready (exit code 1) at http://127.0.0.1:7777.",
            Path::new("/home/ada/.config/plexus/desktop/server.log"),
            "  boom: something broke\n",
        );
        assert!(message.contains("exit code 1"), "{message}");
        assert!(
            message.contains("Log file: /home/ada/.config/plexus/desktop/server.log"),
            "{message}"
        );
        assert!(message.contains("--- server output ---"), "{message}");
        assert!(message.contains("boom: something broke"), "{message}");
    }

    #[test]
    fn startup_failure_message_omits_empty_excerpt() {
        let message =
            format_startup_failure("Could not launch", Path::new("/tmp/server.log"), "   \n");
        assert!(message.contains("Log file: /tmp/server.log"), "{message}");
        assert!(!message.contains("--- server output ---"), "{message}");
    }

    #[test]
    fn address_in_use_detection_matches_common_server_errors() {
        assert!(is_address_in_use(
            "Error: listen EADDRINUSE: address already in use 127.0.0.1:7777"
        ));
        assert!(is_address_in_use("Address already in use"));
        assert!(is_address_in_use("Port 7777 is in use by another process"));
        assert!(!is_address_in_use("Error: Cannot find module 'next'"));
        assert!(!is_address_in_use(""));
    }

    #[test]
    fn log_buffer_keeps_a_bounded_tail() {
        let mut buffer = LogBuffer::default();
        for index in 0..4_000 {
            buffer.push_str(&format!("line-{index}\n"));
        }
        let snapshot = buffer.snapshot();
        assert!(snapshot.len() <= LOG_BUFFER_LIMIT);
        assert!(snapshot.ends_with("line-3999\n"));
        assert!(!snapshot.contains("line-0\n"));
    }

    #[test]
    fn read_log_tail_bounds_output_and_handles_missing_files() {
        let temp = TempDir::new("logtail");
        let path = temp.path.join("server.log");
        assert_eq!(read_log_tail(&path, 100), "");
        fs::write(&path, "abcdefghij").expect("write log");
        assert_eq!(read_log_tail(&path, 4), "ghij");
        assert_eq!(read_log_tail(&path, 100), "abcdefghij");
    }

    #[cfg(unix)]
    #[test]
    fn managed_server_redirects_stdout_and_stderr_to_the_log() {
        let temp = TempDir::new("stdout");
        let config = test_config(
            &temp,
            "echo 'booting dashboard' ; echo 'stderr warning' >&2 ; exit 0",
            0,
        );
        let launch = build_server_launch(&config, 7777);
        let mut managed = ManagedServer::spawn(&launch).expect("spawn fake server");
        let status = wait_until_status(&mut managed);
        assert_eq!(status.code(), Some(0));

        assert!(
            wait_until(Duration::from_secs(3), || {
                let log = read_log_tail(&config.log_file, 10_000);
                log.contains("booting dashboard") && log.contains("stderr warning")
            }),
            "log did not capture stdout/stderr: {:?}",
            read_log_tail(&config.log_file, 10_000)
        );
        let log = read_log_tail(&config.log_file, 10_000);
        assert!(
            log.contains("[plexus] starting Plexus dashboard server:"),
            "{log}"
        );
    }

    fn wait_until_status(managed: &mut ManagedServer) -> ExitStatus {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = managed.try_wait_status() {
                return status;
            }
            assert!(
                Instant::now() < deadline,
                "fake server did not exit in time"
            );
            thread::sleep(Duration::from_millis(15));
        }
    }

    #[cfg(unix)]
    #[test]
    fn terminate_kills_the_process_group() {
        let temp = TempDir::new("terminate");
        let config = test_config(&temp, "sleep 30 & wait", 0);
        let launch = build_server_launch(&config, 7777);
        let mut managed = ManagedServer::spawn(&launch).expect("spawn sleeper");
        let pid = managed.pid();
        assert!(
            wait_until(Duration::from_secs(2), || process_alive(pid)),
            "child never started"
        );
        let started = Instant::now();
        managed.terminate();
        assert!(
            started.elapsed() < GRACE_TIMEOUT + KILL_TIMEOUT,
            "terminate took too long"
        );
        assert!(!process_alive(pid), "child process survived terminate()");
        assert!(
            wait_until(Duration::from_secs(2), || !process_group_alive(pid)),
            "process group survived terminate()"
        );
    }

    #[cfg(unix)]
    #[test]
    fn dropping_a_live_server_kills_the_child() {
        let temp = TempDir::new("drop");
        let config = test_config(&temp, "sleep 30", 0);
        let launch = build_server_launch(&config, 7777);
        let managed = ManagedServer::spawn(&launch).expect("spawn sleeper");
        let pid = managed.pid();
        assert!(wait_until(Duration::from_secs(2), || process_alive(pid)));
        drop(managed);
        assert!(
            wait_until(Duration::from_secs(2), || !process_alive(pid)),
            "child process survived drop()"
        );
    }

    #[cfg(unix)]
    #[test]
    fn wait_until_ready_reports_exit_code_and_log_excerpt() {
        let temp = TempDir::new("exits");
        let config = test_config(&temp, "echo 'fatal: config unreadable' >&2; exit 7", 0);
        let launch = build_server_launch(&config, 7791);
        let managed = Arc::new(Mutex::new(ManagedServer::spawn(&launch).expect("spawn")));
        let outcome = wait_until_ready(
            &managed,
            DEFAULT_HOST,
            7791,
            Duration::from_secs(5),
            Duration::from_millis(10),
            &|| false,
        );
        match outcome {
            WaitOutcome::Failed { message, retryable } => {
                assert!(!retryable, "{message}");
                assert!(message.contains("exit code 7"), "{message}");
                assert!(message.contains("http://127.0.0.1:7791"), "{message}");
                assert!(message.contains("fatal: config unreadable"), "{message}");
                assert!(
                    message.contains(&format!("Log file: {}", config.log_file.display())),
                    "{message}"
                );
            }
            other => panic!("expected exit failure, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn wait_until_ready_marks_address_in_use_as_retryable() {
        let temp = TempDir::new("eaddrinuse");
        let config = test_config(
            &temp,
            "echo 'Error: listen EADDRINUSE: address already in use 127.0.0.1:7792' >&2; exit 1",
            0,
        );
        let launch = build_server_launch(&config, 7792);
        let managed = Arc::new(Mutex::new(ManagedServer::spawn(&launch).expect("spawn")));
        let outcome = wait_until_ready(
            &managed,
            DEFAULT_HOST,
            7792,
            Duration::from_secs(5),
            Duration::from_millis(10),
            &|| false,
        );
        match outcome {
            WaitOutcome::Failed { message, retryable } => {
                assert!(retryable, "{message}");
                assert!(message.contains("EADDRINUSE"), "{message}");
            }
            other => panic!("expected retryable failure, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn wait_until_ready_times_out_terminates_child_and_includes_log() {
        let temp = TempDir::new("timeout");
        let config = test_config(&temp, "echo 'slow boot'; sleep 30", 0);
        let launch = build_server_launch(&config, 7793);
        let managed = Arc::new(Mutex::new(ManagedServer::spawn(&launch).expect("spawn")));
        let pid = lock_state(&managed).pid();
        let started = Instant::now();
        let outcome = wait_until_ready(
            &managed,
            DEFAULT_HOST,
            7793,
            Duration::from_millis(180),
            Duration::from_millis(20),
            &|| false,
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "timeout path ignored the readiness deadline"
        );
        match outcome {
            WaitOutcome::Failed { message, retryable } => {
                assert!(!retryable, "{message}");
                assert!(
                    message.contains("Timed out waiting for the Plexus dashboard"),
                    "{message}"
                );
                assert!(message.contains("http://127.0.0.1:7793"), "{message}");
                assert!(message.contains("Log file:"), "{message}");
                assert!(message.contains("slow boot"), "{message}");
            }
            other => panic!("expected timeout failure, got {other:?}"),
        }
        assert!(
            wait_until(Duration::from_secs(3), || !process_alive(pid)),
            "child survived readiness timeout"
        );
    }

    #[cfg(unix)]
    #[test]
    fn ensure_retries_address_in_use_and_reports_log_with_attempts() {
        let temp = TempDir::new("retry");
        let counter = temp.path.join("attempts.log");
        let script = format!(
            "echo attempt >> '{}'\necho 'Error: listen EADDRINUSE: address already in use 127.0.0.1:7794' >&2\nexit 1\n",
            counter.display()
        );
        let preferred = unused_port();
        let config = test_config(&temp, &script, preferred);
        let manager = ServerManager::new(DEFAULT_HOST);
        let error = manager
            .ensure(&config, &|| false)
            .expect_err("expected ensure to fail");
        match error {
            EnsureError::Failed(message) => {
                assert!(message.contains("exit code 1"), "{message}");
                assert!(message.contains("EADDRINUSE"), "{message}");
                assert!(
                    message.contains(&format!("Log file: {}", config.log_file.display())),
                    "{message}"
                );
            }
            EnsureError::Cancelled => panic!("unexpected cancellation"),
        }
        let attempts = fs::read_to_string(&counter).expect("read attempt counter");
        assert_eq!(attempts.lines().count(), MAX_START_ATTEMPTS as usize);
        manager.stop();
    }

    #[cfg(unix)]
    #[test]
    fn ensure_stops_retrying_non_retryable_exit() {
        let temp = TempDir::new("nonretry");
        let counter = temp.path.join("attempts.log");
        let script = format!(
            "echo attempt >> '{}'\necho 'Error: Cannot find module next' >&2\nexit 1\n",
            counter.display()
        );
        let config = test_config(&temp, &script, unused_port());
        let manager = ServerManager::new(DEFAULT_HOST);
        let error = manager
            .ensure(&config, &|| false)
            .expect_err("expected ensure to fail");
        assert!(matches!(error, EnsureError::Failed(_)));
        let attempts = fs::read_to_string(&counter).expect("read attempt counter");
        assert_eq!(attempts.lines().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn ensure_reports_spawn_failure_without_retrying() {
        let temp = TempDir::new("spawnfail");
        let mut config = test_config(&temp, "exit 0", unused_port());
        config.node_bin = PathBuf::from("/definitely/missing/node");
        let manager = ServerManager::new(DEFAULT_HOST);
        let error = manager
            .ensure(&config, &|| false)
            .expect_err("expected spawn failure");
        match error {
            EnsureError::Failed(message) => {
                assert!(
                    message.contains("Could not launch the Plexus server process"),
                    "{message}"
                );
                assert!(message.contains("Log file:"), "{message}");
            }
            EnsureError::Cancelled => panic!("unexpected cancellation"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn ensure_cancellation_terminates_the_starting_child_and_never_orphans_it() {
        let temp = TempDir::new("cancel");
        let pid_file = temp.path.join("server.pid");
        let script = format!(
            "echo $$ > '{}'\necho 'starting...'\nsleep 30\n",
            pid_file.display()
        );
        let config = test_config(&temp, &script, unused_port());
        let manager = Arc::new(ServerManager::new(DEFAULT_HOST));
        let cancelled = Arc::new(AtomicBool::new(false));

        let manager_for_thread = Arc::clone(&manager);
        let cancelled_for_thread = Arc::clone(&cancelled);
        let config_for_thread = config.clone();
        let handle = thread::spawn(move || {
            manager_for_thread.ensure(&config_for_thread, &|| {
                cancelled_for_thread.load(Ordering::SeqCst)
            })
        });

        assert!(
            wait_until(Duration::from_secs(5), || pid_file.exists()),
            "fake server never started"
        );
        let pid: u32 = fs::read_to_string(&pid_file)
            .expect("read pid file")
            .trim()
            .parse()
            .expect("parse pid");
        assert!(process_alive(pid), "fake server pid is not alive");
        cancelled.store(true, Ordering::SeqCst);

        let result = handle.join().expect("join ensure thread");
        assert!(
            matches!(result, Err(EnsureError::Cancelled)),
            "expected cancellation, got {result:?}"
        );
        assert!(
            wait_until(Duration::from_secs(4), || !process_alive(pid)),
            "cancelled ensure left an orphaned child process {pid}"
        );
        manager.stop();
    }

    #[test]
    fn ensure_reuses_an_existing_plexus_server_and_stop_leaves_it_running() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind fake plexus");
        let port = listener.local_addr().expect("fake plexus addr").port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_for_thread = Arc::clone(&stop);
        let accepted = Arc::new(AtomicUsize::new(0));
        let accepted_for_thread = Arc::clone(&accepted);
        let handle = thread::spawn(move || {
            use std::io::Read;
            listener.set_nonblocking(true).expect("nonblocking");
            while !stop_for_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        accepted_for_thread.fetch_add(1, Ordering::SeqCst);
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
                        let mut buffer = [0u8; 512];
                        let _ = stream.read(&mut buffer);
                        let body = "<!DOCTYPE html><html><head><title>Plexus Agent Config</title></head></html>";
                        let response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(error) if error.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(_) => break,
                }
            }
        });

        let temp = TempDir::new("reuse");
        let config = LaunchConfig {
            preferred_port: port,
            runtime_dir: temp.path.join("unused-runtime"),
            node_bin: PathBuf::from("/definitely/not/invoked/node"),
            log_dir: temp.path.join("desktop"),
            log_file: temp.path.join("desktop/server.log"),
        };
        let manager = ServerManager::new(DEFAULT_HOST);
        let info = manager
            .ensure(&config, &|| false)
            .expect("ensure should reuse the existing Plexus server");
        assert!(info.reused, "{info:?}");
        assert_eq!(info.port, port);
        assert_eq!(info.base_url, format!("http://127.0.0.1:{port}"));
        assert!(!config.log_file.exists(), "reuse must not spawn a server");

        // Calling ensure again returns the cached reused server.
        let again = manager.ensure(&config, &|| false).expect("second ensure");
        assert_eq!(again, info);

        manager.stop();
        // The externally owned server is still reachable after stop().
        assert_eq!(
            crate::probe::inspect_port(DEFAULT_HOST, port, Duration::from_millis(500)),
            crate::probe::PortState::Plexus
        );

        stop.store(true, Ordering::SeqCst);
        let _ = handle.join();
    }

    #[test]
    fn ensure_cancels_before_scanning_when_quit_was_requested() {
        let temp = TempDir::new("cancel-before");
        let config = LaunchConfig {
            preferred_port: DEFAULT_PORT,
            runtime_dir: temp.path.join("runtime"),
            node_bin: PathBuf::from("/bin/sh"),
            log_dir: temp.path.join("desktop"),
            log_file: temp.path.join("desktop/server.log"),
        };
        let manager = ServerManager::new(DEFAULT_HOST);
        let result = manager.ensure(&config, &|| true);
        assert!(matches!(result, Err(EnsureError::Cancelled)));
        assert_eq!(Platform::current().is_windows(), cfg!(windows));
    }
}
