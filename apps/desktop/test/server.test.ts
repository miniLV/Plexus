import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  DashboardServer,
  type ManagedChild,
  type PortState,
  buildServerUrl,
  selectServerPort,
  terminateChildTree,
} from "../src/server.js";

class FakeChild extends EventEmitter implements ManagedChild {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();
  killSignals: (NodeJS.Signals | number | undefined)[] = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal);
    return true;
  }

  exit(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

function freeOrPlexus(
  plexusPorts: number[],
  occupiedPorts: number[] = [],
): (port: number) => Promise<PortState> {
  return async (port) => {
    if (plexusPorts.includes(port)) return "plexus";
    if (occupiedPorts.includes(port)) return "occupied";
    return "free";
  };
}

describe("buildServerUrl", () => {
  it("builds loopback URLs and brackets IPv6 hosts", () => {
    expect(buildServerUrl("127.0.0.1", 7777)).toBe("http://127.0.0.1:7777");
    expect(buildServerUrl("::1", 7777)).toBe("http://[::1]:7777");
  });
});

describe("selectServerPort", () => {
  it("starts on the preferred port when it is free", async () => {
    await expect(
      selectServerPort({ preferredPort: 7777, inspectPort: freeOrPlexus([]) }),
    ).resolves.toEqual({ port: 7777, action: "start" });
  });

  it("reuses an existing Plexus server on the preferred port", async () => {
    await expect(
      selectServerPort({ preferredPort: 7777, inspectPort: freeOrPlexus([7777]) }),
    ).resolves.toEqual({ port: 7777, action: "reuse" });
  });

  it("skips ports occupied by other processes and picks the next free one", async () => {
    await expect(
      selectServerPort({
        preferredPort: 7777,
        inspectPort: freeOrPlexus([], [7777, 7778]),
      }),
    ).resolves.toEqual({ port: 7779, action: "start" });
  });

  it("reuses an existing Plexus server found while scanning past occupied ports", async () => {
    await expect(
      selectServerPort({
        preferredPort: 7777,
        inspectPort: freeOrPlexus([7778], [7777]),
      }),
    ).resolves.toEqual({ port: 7778, action: "reuse" });
  });

  it("falls back to an OS-assigned port when the whole scan range is occupied", async () => {
    const inspectPort = vi.fn(async () => "occupied" as PortState);
    const findEphemeralPort = vi.fn(async () => 51234);
    await expect(
      selectServerPort({
        preferredPort: 7777,
        inspectPort,
        maxAttempts: 3,
        findEphemeralPort,
      }),
    ).resolves.toEqual({ port: 51234, action: "start" });
    expect(inspectPort).toHaveBeenCalledTimes(3);
    expect(findEphemeralPort).toHaveBeenCalledTimes(1);
  });

  it("does not scan past the top of the valid port range", async () => {
    const inspectPort = vi.fn(async () => "occupied" as PortState);
    const findEphemeralPort = vi.fn(async () => 52000);
    await expect(
      selectServerPort({
        preferredPort: 65534,
        inspectPort,
        maxAttempts: 10,
        findEphemeralPort,
      }),
    ).resolves.toEqual({ port: 52000, action: "start" });
    expect(inspectPort).toHaveBeenCalledTimes(2);
  });
});

describe("DashboardServer", () => {
  it("reuses a Plexus server already running on the preferred port without spawning", async () => {
    const spawnProcess = vi.fn();
    const terminateChild = vi.fn(async () => undefined);
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([7777]),
      spawnProcess,
      terminateChild,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
    });

    const running = await server.ensure();

    expect(running).toEqual({
      url: "http://127.0.0.1:7777",
      port: 7777,
      reused: true,
      owned: false,
    });
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(server.current).toEqual(running);

    await server.stop();
    expect(terminateChild).not.toHaveBeenCalled();
    expect(server.current).toBeNull();
  });

  it("starts exactly one owned server even when ensure() is called concurrently", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const terminateChild = vi.fn(async () => undefined);
    const onLog = vi.fn();
    const probeServer = vi.fn(async (url: string) => url === "http://127.0.0.1:7777");
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess,
      probeServer,
      terminateChild,
      onLog,
      cliEntry: "/fake/plexus-cli.js",
      isElectron: true,
      baseEnv: { PATH: "/usr/bin" },
      pollIntervalMs: 1,
    });

    const [first, second] = await Promise.all([server.ensure(), server.ensure()]);

    expect(first).toEqual(second);
    expect(first).toEqual({
      url: "http://127.0.0.1:7777",
      port: 7777,
      reused: false,
      owned: true,
    });
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnProcess.mock.calls[0] as unknown as [
      string,
      string[],
      { env: NodeJS.ProcessEnv; detached: boolean; stdio: unknown; windowsHide: boolean },
    ];
    expect(command).toBe(process.execPath);
    expect(args).toEqual(["/fake/plexus-cli.js", "start", "-p", "7777", "--host", "127.0.0.1"]);
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(options.env.PORT).toBe("7777");
    expect(options.env.PLEXUS_PORT).toBe("7777");
    expect(options.detached).toBe(process.platform !== "win32");
    expect(options.windowsHide).toBe(true);
    expect(spawnProcess.mock.calls[0]?.[2]?.stdio).toEqual(["ignore", "pipe", "pipe"]);

    await server.stop();
    expect(terminateChild).toHaveBeenCalledTimes(1);
    expect(terminateChild).toHaveBeenCalledWith(child);
    expect(server.current).toBeNull();
  });

  it("forwards child stdout and stderr through onLog", async () => {
    const child = new FakeChild();
    const chunks: string[] = [];
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess: () => child,
      probeServer: async () => {
        child.stdout.write("Starting Plexus dashboard");
        child.stderr.write("some warning");
        return true;
      },
      terminateChild: async () => undefined,
      onLog: (chunk) => chunks.push(chunk),
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    await server.ensure();
    expect(chunks.join("")).toContain("Starting Plexus dashboard");
    expect(chunks.join("")).toContain("some warning");
  });

  it("passes --dev to the CLI in development mode", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const server = new DashboardServer({
      preferredPort: 7780,
      mode: "dev",
      inspectPort: freeOrPlexus([]),
      spawnProcess,
      probeServer: async () => true,
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    await server.ensure();
    expect(spawnProcess.mock.calls[0]?.[1]).toEqual([
      "/fake/plexus-cli.js",
      "start",
      "-p",
      "7780",
      "--host",
      "127.0.0.1",
      "--dev",
    ]);
  });

  it("skips a port occupied by another app and starts on the next free port", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const probeUrls: string[] = [];
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([], [7777]),
      spawnProcess,
      probeServer: async (url) => {
        probeUrls.push(url);
        return true;
      },
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    const running = await server.ensure();
    expect(running).toMatchObject({ port: 7778, url: "http://127.0.0.1:7778" });
    expect(spawnProcess.mock.calls[0]?.[1]).toContain("7778");
    expect(probeUrls).toContain("http://127.0.0.1:7778");
  });

  it("falls back to an ephemeral port when the scan range is fully occupied", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const server = new DashboardServer({
      preferredPort: 7777,
      maxPortAttempts: 2,
      inspectPort: async () => "occupied",
      findEphemeralPort: async () => 51234,
      spawnProcess,
      probeServer: async (url) => url === "http://127.0.0.1:51234",
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    const running = await server.ensure();
    expect(running).toMatchObject({ port: 51234, url: "http://127.0.0.1:51234" });
    expect(spawnProcess.mock.calls[0]?.[1]).toContain("51234");
  });

  it("reports child logs when the server exits before becoming ready", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => {
      setTimeout(() => {
        child.stderr.write("Could not locate apps/web\n");
        child.exit(1);
      }, 5);
      return child;
    });
    const terminateChild = vi.fn(async () => undefined);
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess,
      probeServer: async () => false,
      terminateChild,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 2,
      readinessTimeoutMs: 2000,
    });

    await expect(server.ensure()).rejects.toThrow(/Could not locate apps\/web/);
    expect(spawnProcess).toHaveBeenCalledTimes(1);
    expect(server.current).toBeNull();
  });

  it("retries on another port when the chosen port races with another process", async () => {
    const firstChild = new FakeChild();
    firstChild.pid = 5001;
    const secondChild = new FakeChild();
    secondChild.pid = 5002;

    let firstPortChecks = 0;
    const inspectPort = async (port: number): Promise<PortState> => {
      if (port === 7777) {
        firstPortChecks += 1;
        return firstPortChecks === 1 ? "free" : "occupied";
      }
      return port === 7778 ? "free" : "occupied";
    };

    const spawnProcess = vi
      .fn()
      .mockImplementationOnce(() => {
        setTimeout(() => {
          firstChild.stderr.write("Error: listen EADDRINUSE: address already in use :::7777\n");
          firstChild.exit(1);
        }, 5);
        return firstChild;
      })
      .mockReturnValueOnce(secondChild);

    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort,
      spawnProcess,
      probeServer: async (url) => url === "http://127.0.0.1:7778",
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 2,
      readinessTimeoutMs: 2000,
    });

    const running = await server.ensure();
    expect(running).toMatchObject({ port: 7778, reused: false, owned: true });
    expect(spawnProcess).toHaveBeenCalledTimes(2);
    expect(spawnProcess.mock.calls[1]?.[1]).toContain("7778");
  });

  it("does not retry when the child fails for a non-port reason", async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => {
      setTimeout(() => {
        child.stderr.write("Could not resolve the Next.js CLI\n");
        child.exit(1);
      }, 5);
      return child;
    });
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess,
      probeServer: async () => false,
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 2,
      readinessTimeoutMs: 2000,
    });

    await expect(server.ensure()).rejects.toThrow(/Could not resolve the Next\.js CLI/);
    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it("times out, terminates the child, and includes logs in the error", async () => {
    const child = new FakeChild();
    const terminateChild = vi.fn(async (target: ManagedChild) => {
      (target as FakeChild).exit(null, "SIGTERM");
    });
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess: () => {
        child.stderr.write("still compiling\n");
        return child;
      },
      probeServer: async () => false,
      terminateChild,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 2,
      readinessTimeoutMs: 20,
    });

    await expect(server.ensure()).rejects.toThrow(/Timed out[\s\S]*still compiling/);
    expect(terminateChild).toHaveBeenCalledTimes(1);
    expect(server.current).toBeNull();
  });

  it("clears the running server when the owned child exits unexpectedly, and can restart", async () => {
    const firstChild = new FakeChild();
    firstChild.pid = 6001;
    const secondChild = new FakeChild();
    secondChild.pid = 6002;
    const spawnProcess = vi.fn().mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess,
      probeServer: async () => true,
      terminateChild: async () => undefined,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    await server.ensure();
    firstChild.exit(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(server.current).toBeNull();

    const restarted = await server.ensure();
    expect(restarted).toMatchObject({ port: 7777, owned: true });
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it("cancels an in-flight startup when stop() is called", async () => {
    const child = new FakeChild();
    let releaseProbe: (value: boolean) => void = () => undefined;
    const terminateChild = vi.fn(async (target: ManagedChild) => {
      (target as FakeChild).exit(null, "SIGTERM");
    });
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([]),
      spawnProcess: () => child,
      probeServer: () =>
        new Promise<boolean>((resolve) => {
          releaseProbe = resolve;
        }),
      terminateChild,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
      pollIntervalMs: 1,
    });

    const pending = server.ensure();
    await vi.waitFor(() => expect(child.listenerCount("exit")).toBeGreaterThan(0));
    await server.stop();
    releaseProbe(false);

    await expect(pending).rejects.toThrow(/cancelled|stopped|exited/i);
    expect(terminateChild).toHaveBeenCalledTimes(1);
    expect(server.current).toBeNull();
  });

  it("does not treat a reused external server as owned when stopping", async () => {
    const terminateChild = vi.fn(async () => undefined);
    const server = new DashboardServer({
      preferredPort: 7777,
      inspectPort: freeOrPlexus([7777]),
      spawnProcess: vi.fn(),
      terminateChild,
      cliEntry: "/fake/plexus-cli.js",
      baseEnv: {},
    });
    await server.ensure();
    await server.stop();
    expect(terminateChild).not.toHaveBeenCalled();
  });

  it("starts the bundled resources/plexus CLI in a packaged build", async () => {
    const resourcesPath = mkdtempSync(path.join(tmpdir(), "plexus-packaged-"));
    const cliEntry = path.join(resourcesPath, "plexus", "dist", "bin.js");
    mkdirSync(path.dirname(cliEntry), { recursive: true });
    writeFileSync(cliEntry, "// bundled cli", "utf8");

    try {
      const child = new FakeChild();
      const spawnProcess = vi.fn(() => child);
      const server = new DashboardServer({
        preferredPort: 7777,
        inspectPort: freeOrPlexus([]),
        spawnProcess,
        probeServer: async () => true,
        terminateChild: async () => undefined,
        isElectron: true,
        isPackaged: true,
        resourcesPath,
        baseEnv: {},
        pollIntervalMs: 1,
      });

      await server.ensure();
      expect(spawnProcess.mock.calls[0]?.[0]).toBe(process.execPath);
      expect(spawnProcess.mock.calls[0]?.[1]).toEqual([
        cliEntry,
        "start",
        "-p",
        "7777",
        "--host",
        "127.0.0.1",
      ]);
      expect(spawnProcess.mock.calls[0]?.[2]?.env.ELECTRON_RUN_AS_NODE).toBe("1");
      await server.stop();
    } finally {
      rmSync(resourcesPath, { recursive: true, force: true });
    }
  });

  it("reports a clear startup error when the packaged CLI bundle is missing", async () => {
    const resourcesPath = mkdtempSync(path.join(tmpdir(), "plexus-packaged-missing-"));
    try {
      const spawnProcess = vi.fn();
      const server = new DashboardServer({
        preferredPort: 7777,
        inspectPort: freeOrPlexus([]),
        spawnProcess,
        probeServer: async () => true,
        terminateChild: async () => undefined,
        isElectron: true,
        isPackaged: true,
        resourcesPath,
        baseEnv: {},
        pollIntervalMs: 1,
      });

      await expect(server.ensure()).rejects.toThrow(/bundled Plexus CLI/i);
      expect(spawnProcess).not.toHaveBeenCalled();
    } finally {
      rmSync(resourcesPath, { recursive: true, force: true });
    }
  });
});

describe("terminateChildTree", () => {
  it("does nothing when the child already exited", async () => {
    const child = new FakeChild();
    child.exit(0);
    const killProcessGroup = vi.fn();
    await terminateChildTree(child, { platform: "linux", killProcessGroup });
    expect(killProcessGroup).not.toHaveBeenCalled();
    expect(child.killSignals).toEqual([]);
  });

  it("sends SIGTERM to the whole process group on POSIX", async () => {
    const child = new FakeChild();
    const calls: Array<[number, NodeJS.Signals]> = [];
    const killProcessGroup = vi.fn((pid: number, signal: NodeJS.Signals) => {
      calls.push([pid, signal]);
      child.exit(null, signal);
    });

    await terminateChildTree(child, {
      platform: "darwin",
      killProcessGroup,
      isProcessGroupAlive: () => false,
      graceTimeoutMs: 50,
    });

    expect(calls).toEqual([[-4242, "SIGTERM"]]);
    expect(child.killSignals).toEqual([]);
  });

  it("escalates to SIGKILL when the child ignores SIGTERM", async () => {
    const child = new FakeChild();
    const calls: Array<[number, NodeJS.Signals]> = [];
    const killProcessGroup = vi.fn((pid: number, signal: NodeJS.Signals) => {
      calls.push([pid, signal]);
      if (signal === "SIGKILL") child.exit(null, signal);
    });

    await terminateChildTree(child, {
      platform: "linux",
      killProcessGroup,
      isProcessGroupAlive: () => false,
      graceTimeoutMs: 10,
      killTimeoutMs: 30,
    });

    expect(calls).toEqual([
      [-4242, "SIGTERM"],
      [-4242, "SIGKILL"],
    ]);
  });

  it("keeps waiting for the whole process group when the CLI exits before Next.js", async () => {
    const child = new FakeChild();
    let groupAlive = true;
    const calls: Array<[number, NodeJS.Signals]> = [];
    const killProcessGroup = vi.fn((pid: number, signal: NodeJS.Signals) => {
      calls.push([pid, signal]);
      if (signal === "SIGTERM") {
        // The CLI leader dies immediately, but its Next.js child keeps running.
        child.exit(0);
      }
      if (signal === "SIGKILL") {
        groupAlive = false;
      }
    });

    await terminateChildTree(child, {
      platform: "darwin",
      killProcessGroup,
      isProcessGroupAlive: () => groupAlive,
      graceTimeoutMs: 15,
      killTimeoutMs: 100,
    });

    expect(calls).toEqual([
      [-4242, "SIGTERM"],
      [-4242, "SIGKILL"],
    ]);
  });

  it("falls back to child.kill when the process group is already gone", async () => {
    const child = new FakeChild();
    const killProcessGroup = vi.fn(() => {
      const err = new Error("ESRCH") as NodeJS.ErrnoException;
      err.code = "ESRCH";
      throw err;
    });
    const originalKill = child.kill.bind(child);
    child.kill = (signal?: NodeJS.Signals | number) => {
      originalKill(signal);
      if (signal === "SIGTERM") child.exit(null, "SIGTERM");
      return true;
    };

    await terminateChildTree(child, {
      platform: "linux",
      killProcessGroup,
      isProcessGroupAlive: () => false,
      graceTimeoutMs: 20,
    });

    expect(killProcessGroup).toHaveBeenCalledWith(-4242, "SIGTERM");
    expect(child.killSignals).toEqual(["SIGTERM"]);
  });

  it("uses taskkill on Windows and falls back to child.kill if it fails", async () => {
    const child = new FakeChild();
    const runTaskkill = vi.fn(async (pid: number) => {
      child.exit(null, "SIGTERM");
      return pid > 0;
    });
    await terminateChildTree(child, {
      platform: "win32",
      runTaskkill,
      graceTimeoutMs: 20,
      killTimeoutMs: 20,
    });
    expect(runTaskkill).toHaveBeenCalledWith(4242);
    expect(child.killSignals).toEqual([]);

    const stuckChild = new FakeChild();
    const failingTaskkill = vi.fn(async () => false);
    await terminateChildTree(stuckChild, {
      platform: "win32",
      runTaskkill: failingTaskkill,
      graceTimeoutMs: 10,
      killTimeoutMs: 10,
    });
    expect(stuckChild.killSignals).toContain("SIGTERM");
  });
});
