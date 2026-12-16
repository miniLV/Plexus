import { createRequire } from "node:module";
import path from "node:path";

export const APP_NAME = "Plexus";
export const DEFAULT_PORT = 7777;
export const DEFAULT_HOST = "127.0.0.1";

export type DesktopLaunchMode = "auto" | "dev";
export type ServerLaunchMode = "auto" | "dev" | "prod";

export interface ServerLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface ResolveCliEntryOptions {
  env?: NodeJS.ProcessEnv;
  resolvePackage?: (specifier: string) => string;
}

export interface BuildServerLaunchOptions {
  cliEntry: string;
  port: number;
  host?: string;
  mode?: ServerLaunchMode;
  isElectron?: boolean;
  nodeBin?: string;
  baseEnv?: NodeJS.ProcessEnv;
  webDir?: string;
}

function parsePortValue(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number.parseInt(trimmed, 10);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Preferred dashboard port for the desktop shell. An explicit `--port` flag
 * wins over `PLEXUS_PORT`, which wins over the reserved Plexus port 7777.
 */
export function resolvePreferredPort(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port" || arg === "-p") {
      const parsed = parsePortValue(argv[i + 1]);
      if (parsed !== null) return parsed;
    } else if (arg.startsWith("--port=")) {
      const parsed = parsePortValue(arg.slice("--port=".length));
      if (parsed !== null) return parsed;
    } else if (arg.startsWith("-p=")) {
      const parsed = parsePortValue(arg.slice("-p=".length));
      if (parsed !== null) return parsed;
    }
  }
  return parsePortValue(env.PLEXUS_PORT) ?? DEFAULT_PORT;
}

/**
 * `--dev` (or `PLEXUS_DESKTOP_MODE=dev`) forces the dashboard server into
 * development mode. Otherwise the server prefers an existing production build.
 */
export function resolveLaunchMode(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): DesktopLaunchMode {
  if (argv.includes("--dev")) return "dev";
  if (env.PLEXUS_DESKTOP_MODE?.trim().toLowerCase() === "dev") return "dev";
  return "auto";
}

export interface DesktopLaunchConfig {
  preferredPort: number;
  mode: DesktopLaunchMode;
  nodeBin?: string;
}

/** Resolve the desktop shell's startup configuration from argv + env. */
export function resolveDesktopLaunchConfig(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): DesktopLaunchConfig {
  const nodeBin = env.PLEXUS_NODE_BIN?.trim();
  return {
    preferredPort: resolvePreferredPort(argv, env),
    mode: resolveLaunchMode(argv, env),
    nodeBin: nodeBin ? nodeBin : undefined,
  };
}

/** Electron's Chromium profile stays under the single Plexus config root. */
export function resolveDesktopUserDataDir(homeDir: string): string {
  return path.join(homeDir, ".config", "plexus", "desktop");
}

/**
 * Locate the CLI entry (`plexus start`) that already knows how to start the
 * existing Plexus dashboard server. `PLEXUS_CLI_BIN` is an escape hatch for
 * packaged builds where the CLI is bundled outside node_modules.
 */
export function resolveCliEntry(options: ResolveCliEntryOptions = {}): string {
  const explicit = options.env?.PLEXUS_CLI_BIN?.trim();
  if (explicit) return path.resolve(explicit);

  const resolvePackage =
    options.resolvePackage ??
    ((specifier: string) => createRequire(import.meta.url).resolve(specifier));
  try {
    return resolvePackage("plexus-agent-config");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not locate the Plexus CLI (plexus-agent-config). Run "npm run build:cli" from the repository root, or set PLEXUS_CLI_BIN to the built CLI entry. (${detail})`,
    );
  }
}

/**
 * Build the child-process launch spec for the dashboard server.
 *
 * The desktop shell runs the existing CLI instead of duplicating dashboard
 * bootstrap logic. Under Electron, the CLI is executed through Electron's
 * Node runtime (`ELECTRON_RUN_AS_NODE=1`) so the server does not depend on
 * whatever `node` happens to be on PATH. The Next.js process then inherits
 * that environment from the CLI.
 */
export function buildServerLaunch(options: BuildServerLaunchOptions): ServerLaunch {
  const host = options.host ?? DEFAULT_HOST;
  const mode = options.mode ?? "auto";
  const args = [options.cliEntry, "start", "-p", String(options.port), "--host", host];
  if (mode === "dev") args.push("--dev");
  else if (mode === "prod") args.push("--prod");

  const nodeBin = options.nodeBin?.trim();
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(options.baseEnv ?? process.env)) {
    if (nodeBin && key === "ELECTRON_RUN_AS_NODE") continue;
    env[key] = value;
  }
  env.PORT = String(options.port);
  env.PLEXUS_PORT = String(options.port);
  if (options.webDir) env.PLEXUS_WEB_DIR = options.webDir;

  if (nodeBin) {
    return { command: nodeBin, args, env };
  }
  if (options.isElectron) {
    env.ELECTRON_RUN_AS_NODE = "1";
  }
  return { command: process.execPath, args, env };
}
