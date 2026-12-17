import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import {
  DEFAULT_HOST,
  type ServerLaunchMode,
  buildServerLaunch,
  resolveCliEntry,
} from "./runtime.js";

/** Marker served by the existing Plexus dashboard layout. */
export const PLEXUS_PAGE_MARKER = "<title>Plexus Agent Config</title>";
/** Static favicon path; served without compiling app routes in dev mode. */
export const PLEXUS_FAVICON_PATH = "/favicon.svg";
/** Distinctive path data from `apps/web/public/favicon.svg`. */
export const PLEXUS_FAVICON_MARKER = "M18 20h28v8H18zM18 36h28v8H18z";

const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const DEFAULT_READINESS_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_DEV_READINESS_PROBE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_PORT_ATTEMPTS = 20;
const DEFAULT_MAX_START_ATTEMPTS = 3;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_READINESS_TIMEOUT_MS = 30_000;
const DEFAULT_DEV_READINESS_TIMEOUT_MS = 90_000;
const DEFAULT_GRACE_TIMEOUT_MS = 3_000;
const DEFAULT_KILL_TIMEOUT_MS = 2_000;
const LOG_BUFFER_LIMIT = 8_000;
const PROBE_BODY_LIMIT = 512 * 1024;

export type PortState = "plexus" | "occupied" | "free";
export type ServerMode = "auto" | "dev";
export type HttpProbeKind = "plexus" | "response" | "refused" | "timeout" | "error";

export interface HttpProbeResult {
  kind: HttpProbeKind;
  statusCode?: number;
}

export interface RunningServer {
  url: string;
  port: number;
  reused: boolean;
  owned: boolean;
}

export interface PortSelection {
  port: number;
  action: "reuse" | "start";
}

export interface ManagedChild {
  pid?: number;
  exitCode: number | null;
  signalCode?: NodeJS.Signals | null;
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export interface SpawnOptions {
  env: NodeJS.ProcessEnv;
  stdio: ["ignore", "pipe", "pipe"];
  detached: boolean;
  windowsHide: boolean;
}

export type SpawnProcess = (command: string, args: string[], options: SpawnOptions) => ManagedChild;

export interface TerminateChildOptions {
  platform?: NodeJS.Platform;
  graceTimeoutMs?: number;
  killTimeoutMs?: number;
  killProcessGroup?: (pid: number, signal: NodeJS.Signals) => void;
  isProcessGroupAlive?: (pid: number) => boolean;
  runTaskkill?: (pid: number) => Promise<boolean>;
}

export interface SelectServerPortOptions {
  preferredPort: number;
  inspectPort: (port: number) => Promise<PortState>;
  maxAttempts?: number;
  findEphemeralPort?: () => Promise<number>;
}

export interface DashboardServerOptions {
  preferredPort: number;
  host?: string;
  mode?: ServerMode;
  cliEntry?: string;
  baseEnv?: NodeJS.ProcessEnv;
  isElectron?: boolean;
  isPackaged?: boolean;
  resourcesPath?: string;
  appPath?: string;
  nodeBin?: string;
  webDir?: string;
  inspectPort?: (port: number) => Promise<PortState>;
  findEphemeralPort?: () => Promise<number>;
  spawnProcess?: SpawnProcess;
  probeServer?: (baseUrl: string) => Promise<boolean>;
  terminateChild?: (child: ManagedChild) => Promise<void>;
  maxPortAttempts?: number;
  maxStartAttempts?: number;
  readinessTimeoutMs?: number;
  pollIntervalMs?: number;
  graceTimeoutMs?: number;
  killTimeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onLog?: (chunk: string) => void;
}

class StartupError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "StartupError";
  }
}

const defaultSpawnProcess: SpawnProcess = (command, args, options) =>
  spawn(command, args, options) as unknown as ManagedChild;

function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export function buildServerUrl(host: string, port: number): string {
  return `http://${formatHost(host)}:${port}`;
}

function isChildExited(child: ManagedChild): boolean {
  return child.exitCode !== null || (child.signalCode ?? null) !== null;
}

function waitForChildExit(child: ManagedChild, timeoutMs: number): Promise<boolean> {
  if (isChildExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const onExit = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.removeListener?.("exit", onExit);
      resolve(false);
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

function killChildDirect(child: ManagedChild, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {
    // The process is already gone.
  }
}

function defaultIsProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait until both the direct child is reaped and every process in its process
 * group is gone. The CLI exits immediately on SIGTERM, but its Next.js child
 * (or a worker) can still be shutting down for a short while.
 */
async function waitForTermination(
  child: ManagedChild,
  pid: number | undefined,
  groupCreated: boolean,
  timeoutMs: number,
  isProcessGroupAlive: (pid: number) => boolean,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const childGone = isChildExited(child);
    const groupGone = !groupCreated || pid === undefined || !isProcessGroupAlive(pid);
    if (childGone && groupGone) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    if (!childGone) {
      await waitForChildExit(child, Math.min(50, remaining));
    } else {
      await sleepMs(Math.min(50, remaining));
    }
  }
}

function defaultRunTaskkill(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.once("error", () => resolve(false));
    killer.once("exit", (code) => resolve(code === 0));
  });
}

/**
 * Stop a spawned dashboard server. POSIX children are started as process-group
 * leaders so SIGTERM/SIGKILL reaches both the CLI and Next.js. Windows uses
 * `taskkill /T /F` to walk the process tree first.
 */
export async function terminateChildTree(
  child: ManagedChild,
  options: TerminateChildOptions = {},
): Promise<void> {
  if (isChildExited(child)) return;

  const platform = options.platform ?? process.platform;
  const graceTimeoutMs = options.graceTimeoutMs ?? DEFAULT_GRACE_TIMEOUT_MS;
  const killTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;
  const pid = child.pid;

  if (platform === "win32") {
    const runTaskkill = options.runTaskkill ?? defaultRunTaskkill;
    let terminated = false;
    if (pid) {
      try {
        terminated = await runTaskkill(pid);
      } catch {
        terminated = false;
      }
    }
    if (terminated && (await waitForChildExit(child, killTimeoutMs))) return;
    if (isChildExited(child)) return;
    killChildDirect(child, "SIGTERM");
    if (await waitForChildExit(child, graceTimeoutMs)) return;
    killChildDirect(child, "SIGKILL");
    await waitForChildExit(child, killTimeoutMs);
    return;
  }

  const killProcessGroup =
    options.killProcessGroup ??
    ((groupPid: number, signal: NodeJS.Signals) => {
      process.kill(groupPid, signal);
    });
  const isProcessGroupAlive = options.isProcessGroupAlive ?? defaultIsProcessGroupAlive;
  const send = (signal: NodeJS.Signals): boolean => {
    if (pid) {
      try {
        killProcessGroup(-pid, signal);
        return true;
      } catch {
        // Group already gone (or not a group leader); fall back to the child.
      }
    }
    killChildDirect(child, signal);
    return false;
  };

  const groupCreated = send("SIGTERM");
  if (await waitForTermination(child, pid, groupCreated, graceTimeoutMs, isProcessGroupAlive)) {
    return;
  }
  const killedGroup = send("SIGKILL");
  await waitForTermination(
    child,
    pid,
    groupCreated || killedGroup,
    killTimeoutMs,
    isProcessGroupAlive,
  );
}

export function probeHttp(
  url: string,
  options: { timeoutMs?: number; marker?: string } = {},
): Promise<HttpProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    let request: http.ClientRequest | null = null;
    const marker = options.marker ?? PLEXUS_PAGE_MARKER;
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

    const finish = (result: HttpProbeResult, response?: http.IncomingMessage) => {
      if (settled) return;
      settled = true;
      if (response && !response.destroyed) response.destroy();
      if (request && !request.destroyed) request.destroy();
      resolve(result);
    };

    try {
      request = http.get(url, { timeout: timeoutMs }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          if (settled) return;
          body += chunk;
          if (body.includes(marker)) {
            finish({ kind: "plexus", statusCode: response.statusCode }, response);
          } else if (body.length > PROBE_BODY_LIMIT) {
            finish({ kind: "response", statusCode: response.statusCode }, response);
          }
        });
        response.on("end", () => {
          finish(
            {
              kind: body.includes(marker) ? "plexus" : "response",
              statusCode: response.statusCode,
            },
            response,
          );
        });
        response.on("error", () => finish({ kind: "error" }, response));
      });
    } catch {
      resolve({ kind: "error" });
      return;
    }

    request.on("timeout", () => finish({ kind: "timeout" }, undefined));
    request.on("error", (error: NodeJS.ErrnoException) => {
      finish({ kind: error.code === "ECONNREFUSED" ? "refused" : "error" });
    });
  });
}

export async function probePlexusServer(
  baseUrl: string,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const normalized = baseUrl.replace(/\/+$/, "");
  const result = await probeHttp(`${normalized}/`, { timeoutMs: options.timeoutMs });
  return result.kind === "plexus";
}

/**
 * Fast identity check that does not depend on compiling `/` in Next dev mode.
 * The dashboard's static favicon is served immediately even while the first
 * page request is being compiled.
 */
export async function probePlexusFavicon(
  baseUrl: string,
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const normalized = baseUrl.replace(/\/+$/, "");
  const result = await probeHttp(`${normalized}${PLEXUS_FAVICON_PATH}`, {
    marker: PLEXUS_FAVICON_MARKER,
    timeoutMs: options.timeoutMs,
  });
  return result.kind === "plexus";
}

export function canBindPort(port: number, host: string = DEFAULT_HOST): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

export async function inspectPort(
  port: number,
  options: { host?: string; timeoutMs?: number } = {},
): Promise<PortState> {
  const host = options.host ?? DEFAULT_HOST;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const baseUrl = buildServerUrl(host, port);
  const probe = await probeHttp(`${baseUrl}/`, { timeoutMs });
  if (probe.kind === "plexus") return "plexus";
  if (probe.kind === "refused") {
    return (await canBindPort(port, host)) ? "free" : "occupied";
  }
  // A non-matching page, a timeout, or a reset can also mean a Plexus dev
  // server is still compiling its first page; the static favicon answers
  // immediately in that case.
  if (await probePlexusFavicon(baseUrl, { timeoutMs })) return "plexus";
  if (probe.kind === "error") {
    return (await canBindPort(port, host)) ? "free" : "occupied";
  }
  // A response from another app, or a listener that accepts but never answers.
  return "occupied";
}

export function findEphemeralPort(host: string = DEFAULT_HOST): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => {
        if (port) resolve(port);
        else reject(new Error("Could not allocate an ephemeral port for the Plexus dashboard."));
      });
    });
  });
}

export async function selectServerPort(options: SelectServerPortOptions): Promise<PortSelection> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_PORT_ATTEMPTS);
  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const port = options.preferredPort + offset;
    if (port > 65535) break;
    const state = await options.inspectPort(port);
    if (state === "plexus") return { port, action: "reuse" };
    if (state === "free") return { port, action: "start" };
  }
  const port = await (options.findEphemeralPort ?? findEphemeralPort)();
  return { port, action: "start" };
}

/**
 * Owns at most one app-level dashboard server.
 *
 * `ensure()` reuses an existing Plexus server when one is already listening on
 * the preferred port (or while scanning past occupied ports); otherwise it
 * starts the existing CLI server on the first free port. Concurrent calls
 * share a single startup promise, so only one server is ever spawned.
 */
export class DashboardServer {
  private readonly preferredPort: number;
  private readonly host: string;
  private readonly mode: ServerMode;
  private readonly cliEntry: string | undefined;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly isElectron: boolean;
  private readonly isPackaged: boolean;
  private readonly resourcesPath: string | undefined;
  private readonly appPath: string | undefined;
  private readonly nodeBin: string | undefined;
  private readonly webDir: string | undefined;
  private readonly inspectPortFn: (port: number) => Promise<PortState>;
  private readonly findEphemeralPortFn: () => Promise<number>;
  private readonly spawnProcess: SpawnProcess;
  private readonly probeServerFn: (baseUrl: string) => Promise<boolean>;
  private readonly terminateChildFn: (child: ManagedChild) => Promise<void>;
  private readonly maxPortAttempts: number;
  private readonly maxStartAttempts: number;
  private readonly readinessTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly graceTimeoutMs: number;
  private readonly killTimeoutMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onLog: ((chunk: string) => void) | undefined;

  private runningServer: RunningServer | null = null;
  private starting: Promise<RunningServer> | null = null;
  private child: ManagedChild | null = null;
  private generation = 0;
  private logBuffer = "";

  constructor(options: DashboardServerOptions) {
    const mode = options.mode ?? "auto";
    this.preferredPort = options.preferredPort;
    this.host = options.host ?? DEFAULT_HOST;
    this.mode = mode;
    this.cliEntry = options.cliEntry;
    this.baseEnv = options.baseEnv ?? process.env;
    this.isElectron = options.isElectron ?? Boolean(process.versions.electron);
    this.isPackaged = options.isPackaged ?? false;
    this.resourcesPath = options.resourcesPath;
    this.appPath = options.appPath;
    this.nodeBin = options.nodeBin;
    this.webDir = options.webDir;
    this.graceTimeoutMs = options.graceTimeoutMs ?? DEFAULT_GRACE_TIMEOUT_MS;
    this.killTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;
    this.inspectPortFn = options.inspectPort ?? ((port) => inspectPort(port, { host: this.host }));
    this.findEphemeralPortFn = options.findEphemeralPort ?? (() => findEphemeralPort(this.host));
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.probeServerFn =
      options.probeServer ??
      ((baseUrl) =>
        probePlexusServer(baseUrl, {
          timeoutMs:
            mode === "dev"
              ? DEFAULT_DEV_READINESS_PROBE_TIMEOUT_MS
              : DEFAULT_READINESS_PROBE_TIMEOUT_MS,
        }));
    this.terminateChildFn =
      options.terminateChild ??
      ((child) =>
        terminateChildTree(child, {
          graceTimeoutMs: this.graceTimeoutMs,
          killTimeoutMs: this.killTimeoutMs,
        }));
    this.maxPortAttempts = options.maxPortAttempts ?? DEFAULT_MAX_PORT_ATTEMPTS;
    this.maxStartAttempts = Math.max(1, options.maxStartAttempts ?? DEFAULT_MAX_START_ATTEMPTS);
    this.readinessTimeoutMs =
      options.readinessTimeoutMs ??
      (this.mode === "dev" ? DEFAULT_DEV_READINESS_TIMEOUT_MS : DEFAULT_READINESS_TIMEOUT_MS);
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.onLog = options.onLog;
  }

  get current(): RunningServer | null {
    return this.runningServer;
  }

  ensure(): Promise<RunningServer> {
    if (this.runningServer) return Promise.resolve(this.runningServer);
    if (this.starting) return this.starting;

    const generation = ++this.generation;
    const starting = this.startServer(generation).finally(() => {
      if (this.starting === starting) this.starting = null;
    });
    this.starting = starting;
    // Avoid an unhandled rejection if a caller ignores ensure(); callers that
    // await the returned promise still observe the failure.
    void starting.catch(() => undefined);
    return starting;
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const child = this.child;
    this.child = null;
    this.runningServer = null;
    if (child) {
      await this.terminateChildFn(child);
    }
  }

  private active(generation: number): boolean {
    return generation === this.generation;
  }

  private assertActive(generation: number): void {
    if (!this.active(generation)) throw this.cancelledError();
  }

  private cancelledError(): Error {
    return new Error("Plexus dashboard server startup was cancelled.");
  }

  private appendLog(chunk: string): void {
    this.logBuffer += chunk;
    if (this.logBuffer.length > LOG_BUFFER_LIMIT) {
      this.logBuffer = this.logBuffer.slice(-LOG_BUFFER_LIMIT);
    }
    this.onLog?.(chunk);
  }

  private logsSuffix(): string {
    const logs = this.logBuffer.trim();
    return logs ? `\n--- server output ---\n${logs}` : "";
  }

  private async startServer(generation: number): Promise<RunningServer> {
    this.logBuffer = "";
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxStartAttempts; attempt += 1) {
      this.assertActive(generation);
      const selection = await selectServerPort({
        preferredPort: this.preferredPort,
        inspectPort: this.inspectPortFn,
        maxAttempts: this.maxPortAttempts,
        findEphemeralPort: this.findEphemeralPortFn,
      });
      this.assertActive(generation);

      const url = buildServerUrl(this.host, selection.port);
      if (selection.action === "reuse") {
        const running: RunningServer = {
          url,
          port: selection.port,
          reused: true,
          owned: false,
        };
        this.runningServer = running;
        return running;
      }

      try {
        const child = await this.launchAndWait(selection.port, url, generation);
        this.assertActive(generation);
        if (this.child !== child || isChildExited(child)) {
          throw new StartupError(
            `Plexus dashboard server exited before it could be used.${this.logsSuffix()}`,
            false,
          );
        }
        const running: RunningServer = {
          url,
          port: selection.port,
          reused: false,
          owned: true,
        };
        this.runningServer = running;
        return running;
      } catch (error) {
        lastError = error;
        if (!this.active(generation)) throw this.cancelledError();
        if (error instanceof StartupError && error.retryable && attempt < this.maxStartAttempts) {
          continue;
        }
        throw error;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("Could not start the Plexus dashboard server.");
  }

  private async launchAndWait(
    port: number,
    baseUrl: string,
    generation: number,
  ): Promise<ManagedChild> {
    const cliEntry =
      this.cliEntry ??
      resolveCliEntry({
        env: this.baseEnv,
        isPackaged: this.isPackaged,
        resourcesPath: this.resourcesPath,
        appPath: this.appPath,
      });
    this.assertActive(generation);
    const launch = buildServerLaunch({
      cliEntry,
      port,
      host: this.host,
      mode: this.mode as ServerLaunchMode,
      isElectron: this.isElectron,
      nodeBin: this.nodeBin,
      baseEnv: this.baseEnv,
      webDir: this.webDir,
    });

    const child = this.spawnProcess(launch.command, launch.args, {
      env: launch.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    if (!this.active(generation)) {
      await this.terminateChildFn(child);
      throw this.cancelledError();
    }
    this.child = child;

    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let resolveExit: (value: { code: number | null; signal: NodeJS.Signals | null }) => void = () =>
      undefined;
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        resolveExit = resolve;
      },
    );

    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      exited = { code, signal };
      resolveExit(exited);
      if (this.child === child) {
        this.child = null;
        if (this.runningServer?.owned) this.runningServer = null;
      }
    });

    let spawnError: Error | null = null;
    child.once("error", (error: Error) => {
      spawnError = error;
    });

    const bindOutput = (stream: NodeJS.ReadableStream | null | undefined) => {
      if (!stream) return;
      stream.on("data", (chunk: Buffer | string) => {
        this.appendLog(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      });
    };
    bindOutput(child.stdout);
    bindOutput(child.stderr);

    const deadline = this.now() + this.readinessTimeoutMs;
    while (true) {
      if (exited) throw this.exitToError(baseUrl, exited);
      if (spawnError) throw this.spawnFailure(spawnError);
      this.assertActive(generation);

      const healthy = await this.probeServerFn(baseUrl);

      if (exited) throw this.exitToError(baseUrl, exited);
      if (spawnError) throw this.spawnFailure(spawnError);
      this.assertActive(generation);

      if (healthy) return child;

      if (this.now() >= deadline) {
        await this.terminateChildFn(child);
        throw new Error(
          `Timed out waiting for the Plexus dashboard at ${baseUrl} after ${this.readinessTimeoutMs}ms.${this.logsSuffix()}`,
        );
      }

      await Promise.race([this.sleep(this.pollIntervalMs), exitPromise]);
    }
  }

  private exitToError(
    baseUrl: string,
    exited: { code: number | null; signal: NodeJS.Signals | null },
  ): StartupError {
    const detail = exited.signal
      ? `signal ${exited.signal}`
      : `exit code ${exited.code ?? "unknown"}`;
    const retryable = /EADDRINUSE|address already in use|port\s+\d+\s+is in use/i.test(
      this.logBuffer,
    );
    return new StartupError(
      `Plexus dashboard server exited before it became ready (${detail}) at ${baseUrl}.${this.logsSuffix()}`,
      retryable,
    );
  }

  private spawnFailure(error: Error): StartupError {
    return new StartupError(
      `Could not launch the Plexus CLI process: ${error.message}${this.logsSuffix()}`,
      false,
    );
  }
}
