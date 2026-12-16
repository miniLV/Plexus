import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildIsolatedEnv } from "./env.js";
import {
  allocateFreePort,
  killPortOwners,
  killProcessTree,
  waitForHttpOk,
  waitForPortClosed,
} from "./processes.js";

export interface NextServerHandle {
  port: number;
  baseUrl: string;
  stop(): Promise<void>;
  readLogs(): string;
}

function resolveNextBin(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, "node_modules", "next", "dist", "bin", "next"),
    path.join(repoRoot, "apps", "web", "node_modules", "next", "dist", "bin", "next"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error(`Could not locate the Next.js CLI under ${repoRoot}. Run "npm ci" first.`);
  }
  return found;
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

/**
 * Start the production Next.js dashboard server (`next start`) on an ephemeral
 * loopback port with an isolated HOME. Never uses `next dev`: E2E runs against
 * the production build and avoids Next dev's first-compile latency and
 * `next-env.d.ts` churn.
 */
export async function startNextServer(
  repoRoot: string,
  home: string,
  extraEnv: Record<string, string> = {},
): Promise<NextServerHandle> {
  const port = await allocateFreePort();
  const nextBin = resolveNextBin(repoRoot);
  const env = buildIsolatedEnv(home, {
    NODE_ENV: "production",
    PORT: String(port),
    PLEXUS_PORT: String(port),
    ...extraEnv,
  });

  let logs = "";
  const appendLogs = (chunk: Buffer | string) => {
    logs += String(chunk);
    if (logs.length > 20_000) logs = logs.slice(-20_000);
  };

  const child = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: path.join(repoRoot, "apps", "web"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // Own process group on POSIX so teardown can stop the whole next-server tree.
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  child.stdout?.on("data", appendLogs);
  child.stderr?.on("data", appendLogs);

  let earlyExit: string | undefined;
  child.once("exit", (code, signal) => {
    earlyExit = `next start exited early (code=${code ?? "null"}, signal=${signal ?? "null"})`;
  });

  let stopping = false;
  async function stop(): Promise<void> {
    if (stopping) return;
    stopping = true;
    if (child.exitCode === null && child.signalCode === null) {
      killProcessTree(child.pid ?? 0, "SIGTERM");
      if (!(await waitForExit(child, 5000))) {
        killProcessTree(child.pid ?? 0, "SIGKILL");
        await waitForExit(child, 2000);
      }
    }
    if (!(await waitForPortClosed(port, 5000))) {
      killPortOwners(port);
      await waitForPortClosed(port, 3000);
    }
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHttpOk(`${baseUrl}/skills`, 60_000, { abort: () => earlyExit });
  } catch (error) {
    await stop();
    throw new Error(`${(error as Error).message}\n--- next start output ---\n${logs.slice(-4000)}`);
  }

  return { port, baseUrl, stop, readLogs: () => logs };
}
