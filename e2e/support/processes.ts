import { spawnSync } from "node:child_process";
import net from "node:net";

/** Reserved for local Plexus development; E2E must never allocate this port. */
export const RESERVED_PLEXUS_PORT = 7777;

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Allocate a free loopback port that is never Plexus' reserved dev port.
 *
 * Using 7777 could make the desktop shell reuse a developer's running Plexus
 * server instead of starting its own, and would let E2E hit a real store.
 */
export async function allocateFreePort(host = "127.0.0.1"): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, host, () => {
        const address = server.address();
        const chosen = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolve(chosen));
      });
    });
    if (port > 0 && port !== RESERVED_PLEXUS_PORT && (await canListen(port, host))) {
      return port;
    }
  }
  throw new Error("Could not allocate a free loopback port for the E2E run");
}

export function isPortOpen(port: number, host = "127.0.0.1", timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export async function waitForPortClosed(
  port: number,
  timeoutMs = 10_000,
  host = "127.0.0.1",
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port, host))) return true;
    await delay(200);
  }
  return !(await isPortOpen(port, host));
}

export async function waitForHttpOk(
  url: string,
  timeoutMs: number,
  options: { abort?: () => string | undefined } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response yet";
  while (Date.now() < deadline) {
    const abortReason = options.abort?.();
    if (abortReason) throw new Error(abortReason);
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status === 200) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url} (${lastError})`);
}

/** Terminate a child process and, on POSIX, its whole process group. */
export function killProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM"): void {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Best-effort cleanup for a server that still holds the test port after a
 * crashed Electron run. Cross-platform (lsof on macOS/Linux, netstat on
 * Windows); it is only a safety net for the happy-path graceful quit.
 */
export function killPortOwners(port: number): void {
  if (process.platform === "win32") {
    const result = spawnSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf8",
      windowsHide: true,
    });
    const pids = new Set<number>();
    for (const line of (result.stdout ?? "").split(/\r?\n/)) {
      if (!line.includes("LISTENING")) continue;
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 5 && parts[1]?.endsWith(`:${port}`)) {
        const pid = Number.parseInt(parts[4] ?? "", 10);
        if (Number.isFinite(pid) && pid > 0) pids.add(pid);
      }
    }
    for (const pid of pids) {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    return;
  }

  const result = spawnSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0 || !result.stdout) return;
  for (const token of result.stdout.trim().split(/\s+/)) {
    const pid = Number.parseInt(token, 10);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone or not ours.
    }
  }
}
