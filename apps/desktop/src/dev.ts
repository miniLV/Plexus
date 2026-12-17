/**
 * Development-mode helpers for running the Tauri shell (`tauri dev`) against a
 * freshly staged standalone runtime and bundled Node sidecar.
 *
 * The Tauri shell reads `PLEXUS_DESKTOP_RUNTIME_DIR` and
 * `PLEXUS_DESKTOP_NODE_BIN` to locate the runtime and Node binary during
 * development, exactly like the packaged app uses its bundled resources and
 * sidecar. Keeping this mapping in a pure helper makes it unit-testable
 * without invoking Tauri or Rust.
 */
import path from "node:path";

export interface DevEnvironmentOptions {
  baseEnv?: NodeJS.ProcessEnv;
  /** Staged standalone runtime directory (`<stage>/apps/web/server.js`). */
  stageDir: string;
  /** Staged Node sidecar binary. */
  nodeBinaryPath: string;
  /** Optional preferred dashboard port (`PLEXUS_PORT`). */
  port?: number;
  /** Optional server log directory override (`PLEXUS_DESKTOP_LOG_DIR`). */
  logDir?: string;
}

/**
 * Build the environment for `tauri dev`. The two Plexus overrides always win
 * over inherited values so the shell cannot accidentally pick up an older
 * staging directory or a system Node binary.
 */
export function buildDevEnvironment(options: DevEnvironmentOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  env.PLEXUS_DESKTOP_RUNTIME_DIR = path.resolve(options.stageDir);
  env.PLEXUS_DESKTOP_NODE_BIN = path.resolve(options.nodeBinaryPath);
  if (options.port !== undefined) {
    env.PLEXUS_PORT = String(options.port);
  }
  if (options.logDir !== undefined) {
    env.PLEXUS_DESKTOP_LOG_DIR = path.resolve(options.logDir);
  }
  return env;
}

/** `tauri dev` arguments, forwarding any user arguments after `--`. */
export function buildTauriDevArgs(passthrough: readonly string[] = []): string[] {
  return ["dev", ...passthrough];
}
