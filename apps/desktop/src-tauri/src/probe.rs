//! Dependency-free loopback HTTP probing and port selection.
//!
//! The desktop shell runs the bundled Next.js standalone server on loopback and
//! must decide (a) whether a port already serves the Plexus dashboard (reuse
//! it), (b) whether it is free (start on it), or (c) whether another service
//! owns it (scan onward). A tiny HTTP/1.1 client over `std::net::TcpStream`
//! keeps the crate free of a TLS/HTTP dependency stack while matching the
//! Electron shell's probe semantics: the dashboard marker is detected as soon
//! as it appears in the body, and the static favicon identifies a Plexus
//! server whose first page is still compiling.

use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

/// Marker served by the existing Plexus dashboard layout (`apps/web/app/layout.tsx`).
pub const PLEXUS_PAGE_MARKER: &str = "<title>Plexus Agent Config</title>";
/// Static favicon path; served without compiling app routes.
pub const PLEXUS_FAVICON_PATH: &str = "/favicon.svg";
/// Distinctive path data from `apps/web/public/favicon.svg`.
pub const PLEXUS_FAVICON_MARKER: &str = "M18 20h28v8H18zM18 36h28v8H18z";

pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_millis(1_500);
pub const DEFAULT_READINESS_PROBE_TIMEOUT: Duration = Duration::from_millis(5_000);
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_millis(250);
pub const DEFAULT_READINESS_TIMEOUT: Duration = Duration::from_millis(30_000);

const PROBE_BODY_LIMIT: usize = 512 * 1024;
const HEADER_LIMIT: usize = 64 * 1024;
const READ_BUFFER_SIZE: usize = 8 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeKind {
    /// The response body contained the expected Plexus marker.
    Plexus,
    /// A valid HTTP response arrived without the marker.
    Response,
    /// Nothing is listening on the port.
    Refused,
    /// The connection or response timed out.
    Timeout,
    /// Transport error, malformed HTTP, or an unparseable target.
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProbeResult {
    pub kind: ProbeKind,
    pub status_code: Option<u16>,
}

impl ProbeResult {
    const fn new(kind: ProbeKind, status_code: Option<u16>) -> Self {
        Self { kind, status_code }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortState {
    /// A Plexus dashboard is already listening here; reuse it.
    Plexus,
    /// Another listener owns the port; scan onward.
    Occupied,
    /// Nothing is listening and we can bind loopback; start here.
    Free,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortAction {
    Reuse,
    Start,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PortSelection {
    pub port: u16,
    pub action: PortAction,
}

/// Format a host for use inside an HTTP URL / Host header (brackets for IPv6).
pub fn format_host(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    }
}

pub fn build_server_url(host: &str, port: u16) -> String {
    format!("http://{}:{}", format_host(host), port)
}

fn contains_marker(body: &[u8], marker: &str) -> bool {
    let needle = marker.as_bytes();
    !needle.is_empty() && body.windows(needle.len()).any(|window| window == needle)
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|position| position + 4)
}

#[derive(Debug, Clone, Copy)]
struct ParsedHeaders {
    status: u16,
    chunked: bool,
    content_length: Option<usize>,
}

fn parse_headers(head: &[u8]) -> Option<ParsedHeaders> {
    let text = std::str::from_utf8(head).ok()?;
    let mut lines = text.split("\r\n");
    let status_line = lines.next()?;
    let mut parts = status_line.split_whitespace();
    let version = parts.next()?;
    if !version.starts_with("HTTP/") {
        return None;
    }
    let status: u16 = parts.next()?.parse().ok()?;
    let mut chunked = false;
    let mut content_length = None;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim();
            if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
                chunked = true;
            } else if name == "content-length" {
                content_length = value.parse::<usize>().ok();
            }
        }
    }
    Some(ParsedHeaders {
        status,
        chunked,
        content_length,
    })
}

#[derive(Debug)]
enum BodyMode {
    Chunked(ChunkedDecoder),
    Length(usize),
    CloseDelimited,
}

impl BodyMode {
    fn from_headers(headers: ParsedHeaders) -> Self {
        if headers.chunked {
            Self::Chunked(ChunkedDecoder::new())
        } else if let Some(length) = headers.content_length {
            Self::Length(length)
        } else {
            Self::CloseDelimited
        }
    }

    /// Feed decoded bytes into `body`; returns `true` once the HTTP body is complete.
    fn feed(&mut self, data: &[u8], body: &mut Vec<u8>) -> Result<bool, ()> {
        match self {
            Self::Chunked(decoder) => {
                decoder.feed(data, body)?;
                Ok(decoder.is_done())
            }
            Self::Length(remaining) => {
                let take = (*remaining).min(data.len());
                body.extend_from_slice(&data[..take]);
                *remaining -= take;
                Ok(*remaining == 0)
            }
            Self::CloseDelimited => {
                body.extend_from_slice(data);
                Ok(false)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChunkState {
    Size,
    Data(usize),
    DataCrlf,
    Done,
}

/// Minimal incremental `Transfer-Encoding: chunked` decoder for streaming bodies.
#[derive(Debug)]
struct ChunkedDecoder {
    state: ChunkState,
    pending: Vec<u8>,
}

impl ChunkedDecoder {
    fn new() -> Self {
        Self {
            state: ChunkState::Size,
            pending: Vec::new(),
        }
    }

    fn is_done(&self) -> bool {
        self.state == ChunkState::Done
    }

    fn feed(&mut self, mut input: &[u8], out: &mut Vec<u8>) -> Result<(), ()> {
        while !input.is_empty() {
            match self.state {
                ChunkState::Done => break,
                ChunkState::Size => {
                    let Some(newline) = input.iter().position(|byte| *byte == b'\n') else {
                        self.pending.extend_from_slice(input);
                        return Ok(());
                    };
                    self.pending.extend_from_slice(&input[..=newline]);
                    input = &input[newline + 1..];
                    let line = String::from_utf8_lossy(&self.pending);
                    let size_text = line.trim().split(';').next().unwrap_or("").trim();
                    let size = usize::from_str_radix(size_text, 16).map_err(|_| ())?;
                    self.pending.clear();
                    if size == 0 {
                        self.state = ChunkState::Done;
                    } else {
                        self.state = ChunkState::Data(size);
                    }
                }
                ChunkState::Data(remaining) => {
                    let take = remaining.min(input.len());
                    out.extend_from_slice(&input[..take]);
                    input = &input[take..];
                    self.state = if take == remaining {
                        ChunkState::DataCrlf
                    } else {
                        ChunkState::Data(remaining - take)
                    };
                }
                ChunkState::DataCrlf => {
                    if self.pending.is_empty() {
                        if input.starts_with(b"\r\n") {
                            input = &input[2..];
                            self.state = ChunkState::Size;
                        } else if input[0] == b'\r' {
                            self.pending.push(b'\r');
                            input = &input[1..];
                        } else if input[0] == b'\n' {
                            input = &input[1..];
                            self.state = ChunkState::Size;
                        } else {
                            // Tolerate malformed framing instead of hanging.
                            input = &input[1..];
                        }
                    } else {
                        if input[0] == b'\n' {
                            input = &input[1..];
                        }
                        self.pending.clear();
                        self.state = ChunkState::Size;
                    }
                }
            }
        }
        Ok(())
    }
}

enum ReadChunk {
    Data(usize),
    Eof,
    Timeout,
    Interrupted,
    Error,
}

fn read_chunk(stream: &mut TcpStream, buffer: &mut [u8], deadline: Instant) -> ReadChunk {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return ReadChunk::Timeout;
    }
    if stream.set_read_timeout(Some(remaining)).is_err() {
        return ReadChunk::Error;
    }
    match stream.read(buffer) {
        Ok(0) => ReadChunk::Eof,
        Ok(read) => ReadChunk::Data(read),
        Err(error) => match error.kind() {
            ErrorKind::WouldBlock | ErrorKind::TimedOut => ReadChunk::Timeout,
            ErrorKind::Interrupted => ReadChunk::Interrupted,
            _ => ReadChunk::Error,
        },
    }
}

fn connect_with_deadline(
    host: &str,
    port: u16,
    deadline: Instant,
) -> Result<TcpStream, ProbeResult> {
    let addresses: Vec<SocketAddr> = match (host, port).to_socket_addrs() {
        Ok(iter) => iter.collect(),
        Err(_) => return Err(ProbeResult::new(ProbeKind::Error, None)),
    };
    if addresses.is_empty() {
        return Err(ProbeResult::new(ProbeKind::Error, None));
    }

    let mut last_kind = ProbeKind::Error;
    for address in addresses {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(ProbeResult::new(ProbeKind::Timeout, None));
        }
        match TcpStream::connect_timeout(&address, remaining) {
            Ok(stream) => return Ok(stream),
            Err(error) => {
                last_kind = match error.kind() {
                    ErrorKind::ConnectionRefused => ProbeKind::Refused,
                    ErrorKind::TimedOut | ErrorKind::WouldBlock => ProbeKind::Timeout,
                    _ => ProbeKind::Error,
                };
            }
        }
    }
    Err(ProbeResult::new(last_kind, None))
}

/// Issue `GET <path>` against `http://<host>:<port>` and classify the response.
///
/// Returns as soon as `marker` is found in the body, so a slow streaming page
/// still identifies Plexus as soon as its `<head>` arrives.
pub fn probe_http(
    host: &str,
    port: u16,
    path: &str,
    timeout: Duration,
    marker: &str,
) -> ProbeResult {
    let deadline = Instant::now() + timeout;
    let mut stream = match connect_with_deadline(host, port, deadline) {
        Ok(stream) => stream,
        Err(result) => return result,
    };

    let request_path = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    let host_header = format!("{}:{}", format_host(host), port);
    let request = format!(
        "GET {request_path} HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: PlexusDesktop\r\nAccept: */*\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    );
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return ProbeResult::new(ProbeKind::Timeout, None);
    }
    if stream.set_write_timeout(Some(remaining)).is_err()
        || stream.write_all(request.as_bytes()).is_err()
        || stream.flush().is_err()
    {
        return ProbeResult::new(ProbeKind::Error, None);
    }

    let mut buffer = [0u8; READ_BUFFER_SIZE];
    let mut raw = Vec::with_capacity(READ_BUFFER_SIZE);
    let header_end = loop {
        if let Some(end) = find_header_end(&raw) {
            break end;
        }
        if raw.len() > HEADER_LIMIT {
            return ProbeResult::new(ProbeKind::Error, None);
        }
        match read_chunk(&mut stream, &mut buffer, deadline) {
            ReadChunk::Data(read) => raw.extend_from_slice(&buffer[..read]),
            ReadChunk::Eof => return ProbeResult::new(ProbeKind::Error, None),
            ReadChunk::Timeout => return ProbeResult::new(ProbeKind::Timeout, None),
            ReadChunk::Interrupted => continue,
            ReadChunk::Error => return ProbeResult::new(ProbeKind::Error, None),
        }
    };

    let Some(headers) = parse_headers(&raw[..header_end]) else {
        return ProbeResult::new(ProbeKind::Error, None);
    };
    let status = headers.status;
    let mut mode = BodyMode::from_headers(headers);
    let mut body = Vec::new();

    let initial = &raw[header_end..];
    let mut done = match mode.feed(initial, &mut body) {
        Ok(done) => done,
        Err(()) => return ProbeResult::new(ProbeKind::Response, Some(status)),
    };
    if contains_marker(&body, marker) {
        return ProbeResult::new(ProbeKind::Plexus, Some(status));
    }
    if body.len() > PROBE_BODY_LIMIT {
        return ProbeResult::new(ProbeKind::Response, Some(status));
    }

    while !done {
        match read_chunk(&mut stream, &mut buffer, deadline) {
            ReadChunk::Data(read) => {
                if mode.feed(&buffer[..read], &mut body).is_err() {
                    return ProbeResult::new(ProbeKind::Response, Some(status));
                }
                if contains_marker(&body, marker) {
                    return ProbeResult::new(ProbeKind::Plexus, Some(status));
                }
                if body.len() > PROBE_BODY_LIMIT {
                    return ProbeResult::new(ProbeKind::Response, Some(status));
                }
                if let BodyMode::Length(0) = mode {
                    done = true;
                }
            }
            ReadChunk::Eof => break,
            ReadChunk::Timeout => return ProbeResult::new(ProbeKind::Timeout, Some(status)),
            ReadChunk::Interrupted => continue,
            ReadChunk::Error => {
                return if contains_marker(&body, marker) {
                    ProbeResult::new(ProbeKind::Plexus, Some(status))
                } else {
                    ProbeResult::new(ProbeKind::Error, Some(status))
                };
            }
        }
    }

    if contains_marker(&body, marker) {
        ProbeResult::new(ProbeKind::Plexus, Some(status))
    } else {
        ProbeResult::new(ProbeKind::Response, Some(status))
    }
}

/// Probe the dashboard root for the Plexus page marker.
pub fn probe_plexus_server(host: &str, port: u16, timeout: Duration) -> bool {
    probe_http(host, port, "/", timeout, PLEXUS_PAGE_MARKER).kind == ProbeKind::Plexus
}

/// Fast identity check that does not depend on compiling `/` in Next dev mode.
/// The dashboard's static favicon is served immediately even while the first
/// page request is being compiled.
pub fn probe_plexus_favicon(host: &str, port: u16, timeout: Duration) -> bool {
    probe_http(
        host,
        port,
        PLEXUS_FAVICON_PATH,
        timeout,
        PLEXUS_FAVICON_MARKER,
    )
    .kind
        == ProbeKind::Plexus
}

/// Whether we can bind the loopback port (used when a probe was inconclusive).
pub fn can_bind_port(host: &str, port: u16) -> bool {
    TcpListener::bind((host, port)).is_ok()
}

/// Find an OS-assigned free loopback port.
pub fn find_ephemeral_port(host: &str) -> Result<u16, String> {
    let listener = TcpListener::bind((host, 0)).map_err(|error| {
        format!("Could not allocate an ephemeral port for the Plexus dashboard: {error}")
    })?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Could not read the ephemeral Plexus dashboard port: {error}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Classify a port as serving Plexus, owned by another app, or free.
pub fn inspect_port(host: &str, port: u16, timeout: Duration) -> PortState {
    let probe = probe_http(host, port, "/", timeout, PLEXUS_PAGE_MARKER);
    match probe.kind {
        ProbeKind::Plexus => PortState::Plexus,
        ProbeKind::Refused => {
            if can_bind_port(host, port) {
                PortState::Free
            } else {
                PortState::Occupied
            }
        }
        _ => {
            // A non-matching page, timeout, or reset can also mean a Plexus
            // server is still compiling its first page; the static favicon
            // answers immediately in that case.
            if probe_plexus_favicon(host, port, timeout) {
                return PortState::Plexus;
            }
            if probe.kind == ProbeKind::Error && can_bind_port(host, port) {
                return PortState::Free;
            }
            PortState::Occupied
        }
    }
}

/// Scan up to `max_attempts` ports from `preferred_port` for a reusable
/// Plexus server or a free port; fall back to an OS-assigned ephemeral port
/// when the whole window is occupied.
pub fn select_server_port<I, E>(
    preferred_port: u16,
    max_attempts: u32,
    mut inspect: I,
    find_ephemeral: E,
) -> Result<PortSelection, String>
where
    I: FnMut(u16) -> PortState,
    E: FnOnce() -> Result<u16, String>,
{
    let attempts = max_attempts.max(1);
    for offset in 0..attempts {
        let raw = preferred_port as u32 + offset;
        if raw > u16::MAX as u32 {
            break;
        }
        let port = raw as u16;
        match inspect(port) {
            PortState::Plexus => {
                return Ok(PortSelection {
                    port,
                    action: PortAction::Reuse,
                });
            }
            PortState::Free => {
                return Ok(PortSelection {
                    port,
                    action: PortAction::Start,
                });
            }
            PortState::Occupied => {}
        }
    }
    let port = find_ephemeral()?;
    Ok(PortSelection {
        port,
        action: PortAction::Start,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::thread::{self, JoinHandle};

    type Handler = Arc<dyn Fn(TcpStream, usize) + Send + Sync + 'static>;

    struct TestServer {
        port: u16,
        stop: Arc<AtomicBool>,
        handle: Option<JoinHandle<()>>,
    }

    impl TestServer {
        fn start<F>(handler: F) -> Self
        where
            F: Fn(TcpStream, usize) + Send + Sync + 'static,
        {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind test listener");
            listener
                .set_nonblocking(true)
                .expect("nonblocking listener");
            let port = listener.local_addr().expect("listener addr").port();
            let stop = Arc::new(AtomicBool::new(false));
            let stop_for_thread = Arc::clone(&stop);
            let handler: Handler = Arc::new(handler);
            let counter = Arc::new(AtomicUsize::new(0));
            let handle = thread::spawn(move || {
                while !stop_for_thread.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let index = counter.fetch_add(1, Ordering::SeqCst);
                            let handler = Arc::clone(&handler);
                            thread::spawn(move || handler(stream, index));
                        }
                        Err(error) if error.kind() == ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(2));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                port,
                stop,
                handle: Some(handle),
            }
        }

        fn url(&self) -> String {
            format!("http://127.0.0.1:{}", self.port)
        }
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn read_request(stream: &mut TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let mut request = Vec::new();
        let mut buffer = [0u8; 1024];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    request.extend_from_slice(&buffer[..read]);
                    if request.windows(4).any(|window| window == b"\r\n\r\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }

    fn send_response(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) {
        let header = format!(
            "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(header.as_bytes());
        let _ = stream.write_all(body);
        let _ = stream.flush();
    }

    fn unused_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind temporary listener");
        let port = listener
            .local_addr()
            .expect("temporary listener addr")
            .port();
        drop(listener);
        port
    }

    const PLEXUS_HTML: &str =
        "<!DOCTYPE html><html><head><title>Plexus Agent Config</title></head><body>dashboard</body></html>";

    #[test]
    fn page_marker_matches_dashboard_layout_and_favicon_marker_matches_asset() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let layout = std::fs::read_to_string(manifest.join("../../web/app/layout.tsx"))
            .expect("read dashboard layout");
        assert!(
            layout.contains("Plexus Agent Config"),
            "layout title drifted"
        );
        assert!(layout.contains("Plexus Agent Config"));
        assert_eq!(PLEXUS_PAGE_MARKER, "<title>Plexus Agent Config</title>");

        let favicon = std::fs::read_to_string(manifest.join("../../web/public/favicon.svg"))
            .expect("read dashboard favicon");
        assert!(
            favicon.contains(PLEXUS_FAVICON_MARKER),
            "favicon marker drifted from apps/web/public/favicon.svg"
        );
    }

    #[test]
    fn probe_detects_page_marker_in_regular_response() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(&mut stream, 200, "text/html", PLEXUS_HTML.as_bytes());
        });
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(1000),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Plexus);
        assert_eq!(result.status_code, Some(200));
        assert!(probe_plexus_server(
            "127.0.0.1",
            server.port,
            Duration::from_millis(1000)
        ));
        assert!(server.url().starts_with("http://127.0.0.1:"));
    }

    #[test]
    fn probe_detects_marker_early_while_body_streams_slowly() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            let body_len = 4096;
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {body_len}\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            );
            let _ =
                stream.write_all(b"<!DOCTYPE html><html><head><title>Plexus Agent Config</title>");
            let _ = stream.flush();
            thread::sleep(Duration::from_millis(250));
            let _ = stream.write_all(&vec![b'x'; body_len - 57]);
            let _ = stream.flush();
        });
        let started = Instant::now();
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(2000),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Plexus);
        assert!(
            started.elapsed() < Duration::from_millis(200),
            "probe waited for the full body instead of stopping at the marker"
        );
    }

    #[test]
    fn probe_decodes_chunked_body_and_finds_marker_split_across_chunks() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
            );
            let chunks: [&[u8]; 3] = [
                b"<html><head><title>Plexus",
                b" Agent Config</title></head><body>ok</body></html>",
                b"",
            ];
            for chunk in chunks {
                if chunk.is_empty() {
                    let _ = stream.write_all(b"0\r\n\r\n");
                } else {
                    let _ = stream.write_all(format!("{:x}\r\n", chunk.len()).as_bytes());
                    let _ = stream.write_all(chunk);
                    let _ = stream.write_all(b"\r\n");
                }
                let _ = stream.flush();
            }
        });
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(1000),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Plexus);
        assert_eq!(result.status_code, Some(200));
    }

    #[test]
    fn probe_reports_non_plexus_http_responses() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(
                &mut stream,
                200,
                "text/html",
                b"<html><title>Some other app</title></html>",
            );
        });
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(1000),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Response);
        assert_eq!(result.status_code, Some(200));
        assert!(!probe_plexus_server(
            "127.0.0.1",
            server.port,
            Duration::from_millis(1000)
        ));
    }

    #[test]
    fn probe_reports_refused_when_nothing_is_listening() {
        let port = unused_port();
        let result = probe_http(
            "127.0.0.1",
            port,
            "/",
            Duration::from_millis(500),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Refused);
        assert_eq!(result.status_code, None);
    }

    #[test]
    fn probe_times_out_when_peer_accepts_but_never_responds() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            thread::sleep(Duration::from_millis(400));
        });
        let started = Instant::now();
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(80),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Timeout);
        assert!(started.elapsed() < Duration::from_millis(1000));
    }

    #[test]
    fn probe_treats_malformed_http_as_error() {
        let server = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            let _ = stream.write_all(b"this is not http\r\n\r\n");
            let _ = stream.flush();
        });
        let result = probe_http(
            "127.0.0.1",
            server.port,
            "/",
            Duration::from_millis(500),
            PLEXUS_PAGE_MARKER,
        );
        assert_eq!(result.kind, ProbeKind::Error);
    }

    #[test]
    fn favicon_probe_recognizes_plexus_and_rejects_other_apps() {
        let plexus = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(
                &mut stream,
                200,
                "image/svg+xml",
                format!("<svg><path d=\"{PLEXUS_FAVICON_MARKER}\"/></svg>").as_bytes(),
            );
        });
        assert!(probe_plexus_favicon(
            "127.0.0.1",
            plexus.port,
            Duration::from_millis(300)
        ));

        let other = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(
                &mut stream,
                200,
                "image/svg+xml",
                b"<svg viewBox='0 0 24 24'><circle r='10'/></svg>",
            );
        });
        assert!(!probe_plexus_favicon(
            "127.0.0.1",
            other.port,
            Duration::from_millis(200)
        ));
    }

    #[test]
    fn inspect_port_classifies_plexus_other_app_hanging_listener_and_free_port() {
        let plexus = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(&mut stream, 200, "text/html", PLEXUS_HTML.as_bytes());
        });
        assert_eq!(
            inspect_port("127.0.0.1", plexus.port, Duration::from_millis(300)),
            PortState::Plexus
        );

        let other = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(&mut stream, 404, "text/plain", b"not found");
        });
        assert_eq!(
            inspect_port("127.0.0.1", other.port, Duration::from_millis(300)),
            PortState::Occupied
        );

        let hanging = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            thread::sleep(Duration::from_millis(500));
        });
        assert_eq!(
            inspect_port("127.0.0.1", hanging.port, Duration::from_millis(60)),
            PortState::Occupied
        );

        let free = unused_port();
        assert_eq!(
            inspect_port("127.0.0.1", free, Duration::from_millis(200)),
            PortState::Free
        );
    }

    #[test]
    fn inspect_port_reuses_plexus_while_first_page_is_still_compiling() {
        let server = TestServer::start(|mut stream, index| {
            read_request(&mut stream);
            if index == 0 {
                thread::sleep(Duration::from_millis(400));
                return;
            }
            send_response(
                &mut stream,
                200,
                "image/svg+xml",
                format!("<svg><path d=\"{PLEXUS_FAVICON_MARKER}\"/></svg>").as_bytes(),
            );
        });
        assert_eq!(
            inspect_port("127.0.0.1", server.port, Duration::from_millis(70)),
            PortState::Plexus
        );
    }

    #[test]
    fn can_bind_port_reflects_listener_state() {
        let ledger = TestServer::start(|mut stream, _| {
            read_request(&mut stream);
            send_response(&mut stream, 200, "text/plain", b"ok");
        });
        assert!(!can_bind_port("127.0.0.1", ledger.port));
        let free = unused_port();
        assert!(can_bind_port("127.0.0.1", free));
    }

    #[test]
    fn find_ephemeral_port_returns_bindable_loopback_port() {
        let port = find_ephemeral_port("127.0.0.1").expect("ephemeral port");
        assert!(port > 0);
        assert!(can_bind_port("127.0.0.1", port));
    }

    #[test]
    fn select_server_port_reuses_plexus_on_the_preferred_port() {
        let mut inspected = Vec::new();
        let selection = select_server_port(
            7777,
            20,
            |port| {
                inspected.push(port);
                PortState::Plexus
            },
            || panic!("should not allocate an ephemeral port"),
        )
        .unwrap();
        assert_eq!(
            selection,
            PortSelection {
                port: 7777,
                action: PortAction::Reuse
            }
        );
        assert_eq!(inspected, vec![7777]);
    }

    #[test]
    fn select_server_port_skips_occupied_ports_and_starts_at_the_first_free_one() {
        let occupied = [7777u16, 7778, 7779];
        let mut inspected = Vec::new();
        let selection = select_server_port(
            7777,
            20,
            |port| {
                inspected.push(port);
                if occupied.contains(&port) {
                    PortState::Occupied
                } else {
                    PortState::Free
                }
            },
            || panic!("should not allocate an ephemeral port"),
        )
        .unwrap();
        assert_eq!(
            selection,
            PortSelection {
                port: 7780,
                action: PortAction::Start
            }
        );
        assert_eq!(inspected, vec![7777, 7778, 7779, 7780]);
    }

    #[test]
    fn select_server_port_reuses_plexus_found_later_in_the_window() {
        let selection = select_server_port(
            7800,
            20,
            |port| match port {
                7800 | 7801 => PortState::Occupied,
                7802 => PortState::Plexus,
                _ => PortState::Free,
            },
            || panic!("should not allocate an ephemeral port"),
        )
        .unwrap();
        assert_eq!(
            selection,
            PortSelection {
                port: 7802,
                action: PortAction::Reuse
            }
        );
    }

    #[test]
    fn select_server_port_falls_back_to_ephemeral_when_the_window_is_full() {
        let mut inspected = Vec::new();
        let selection = select_server_port(
            7777,
            20,
            |port| {
                inspected.push(port);
                PortState::Occupied
            },
            || Ok(43210),
        )
        .unwrap();
        assert_eq!(
            selection,
            PortSelection {
                port: 43210,
                action: PortAction::Start
            }
        );
        assert_eq!(inspected.len(), 20);
        assert_eq!(inspected[0], 7777);
        assert_eq!(inspected[19], 7796);
    }

    #[test]
    fn select_server_port_stops_at_the_end_of_the_port_range() {
        let mut inspected = Vec::new();
        let selection = select_server_port(
            65530,
            20,
            |port| {
                inspected.push(port);
                PortState::Occupied
            },
            || Ok(40000),
        )
        .unwrap();
        assert_eq!(selection.port, 40000);
        assert_eq!(inspected, vec![65530, 65531, 65532, 65533, 65534, 65535]);
    }

    #[test]
    fn select_server_port_propagates_ephemeral_allocation_failure() {
        let error = select_server_port(
            7777,
            2,
            |_| PortState::Occupied,
            || Err("no port".to_string()),
        )
        .unwrap_err();
        assert_eq!(error, "no port");
    }

    #[test]
    fn build_server_url_brackets_ipv6_hosts() {
        assert_eq!(build_server_url("127.0.0.1", 7777), "http://127.0.0.1:7777");
        assert_eq!(build_server_url("::1", 7777), "http://[::1]:7777");
        assert_eq!(build_server_url("[::1]", 7777), "http://[::1]:7777");
    }
}
