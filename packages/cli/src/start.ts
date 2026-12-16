import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import kleur from "kleur";

export interface WebDirOptions {
  dirname: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

export interface DashboardCommand {
  command: string;
  args: string[];
}

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type DashboardMode = "auto" | "dev" | "prod";

export interface ResolveDashboardOptions {
  mode?: DashboardMode;
  host?: string;
}

export interface StartOptions {
  port: number;
  mode: DashboardMode;
  host?: string;
}

function resolveInstalledWebDir(): string | null {
  try {
    const requireFromHere = createRequire(import.meta.url);
    return path.dirname(requireFromHere.resolve("plexus-agent-config-web/package.json"));
  } catch {
    return null;
  }
}

export function findWebDir(options: WebDirOptions): string | null {
  const { dirname, cwd } = options;
  const envWebDir = options.env?.PLEXUS_WEB_DIR?.trim();
  const candidates = [
    envWebDir || null,
    resolveInstalledWebDir(),
    path.resolve(dirname, "../vendor/plexus-agent-config-web"),
    path.resolve(dirname, "../../../apps/web"),
    path.resolve(dirname, "../../apps/web"),
    path.resolve(cwd, "apps/web"),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const c of candidates) {
    if (existsSync(path.join(c, "package.json"))) return c;
  }
  return null;
}

export function parsePortArg(args: string[]): number {
  const flagIdx = args.findIndex((a) => a === "-p" || a === "--port");
  const fromFlag = flagIdx >= 0 ? Number.parseInt(args[flagIdx + 1] ?? "", 10) : Number.NaN;
  if (Number.isInteger(fromFlag)) return fromFlag;
  const positional = args.find((a) => /^\d+$/.test(a));
  const fromPositional = positional !== undefined ? Number.parseInt(positional, 10) : Number.NaN;
  if (Number.isInteger(fromPositional)) return fromPositional;
  return 7777;
}

export function parseModeArg(args: string[]): DashboardMode {
  if (args.includes("--dev")) return "dev";
  if (args.includes("--prod")) return "prod";
  return "auto";
}

export function parseHostArg(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--host" || arg === "-H") {
      const value = args[i + 1];
      return value && !value.startsWith("-") ? value : undefined;
    }
    if (arg.startsWith("--host=")) return arg.slice("--host=".length) || undefined;
    if (arg.startsWith("-H=")) return arg.slice("-H=".length) || undefined;
  }
  return undefined;
}

export function parseStartOptions(args: string[]): StartOptions {
  return {
    port: parsePortArg(args),
    mode: parseModeArg(args),
    host: parseHostArg(args),
  };
}

function defaultResolveNextBin(fromDir: string): string | null {
  try {
    return createRequire(path.join(fromDir, "package.json")).resolve("next/dist/bin/next");
  } catch {
    return null;
  }
}

export function resolveDashboardCommand(
  webDir: string,
  port: number,
  resolveNextBin: (fromDir: string) => string | null = defaultResolveNextBin,
  options: ResolveDashboardOptions = {},
): DashboardCommand | null {
  const nextBin = resolveNextBin(webDir);
  if (!nextBin) return null;
  const mode = options.mode ?? "auto";
  const isProdBuild = existsSync(path.join(webDir, ".next"));
  const useProd = mode === "prod" || (mode === "auto" && isProdBuild);
  const args = [nextBin, useProd ? "start" : "dev", "-p", String(port)];
  if (options.host) args.push("-H", options.host);
  return {
    // Spawn the Node binary directly instead of `npm run` so this works on
    // Windows too, where npm is an npm.cmd shim that spawn() cannot execute.
    command: process.execPath,
    args,
  };
}

function exitCodeForChild(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

export function startDashboard(spec: SpawnSpec): ChildProcess {
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    stdio: "inherit",
  });

  // Forward termination signals from the parent shell (or desktop shell) and
  // wait for Next.js to finish its own graceful shutdown before exiting. If
  // the CLI exits first, its Next child can be left running briefly (or longer
  // with open keep-alive connections), which confuses parent process tracking.
  const forwardSignal = (signal: NodeJS.Signals) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill(signal);
    } catch {
      // The child is already gone.
    }
  };
  const onSigint = () => forwardSignal("SIGINT");
  const onSigterm = () => forwardSignal("SIGTERM");
  const detachSignalHandlers = () => {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  child.on("exit", (code, signal) => {
    detachSignalHandlers();
    process.exit(exitCodeForChild(code, signal));
  });
  child.on("error", (err) => {
    detachSignalHandlers();
    console.error(kleur.red("Fatal:"), err);
    process.exit(1);
  });
  return child;
}
