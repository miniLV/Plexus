import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { delay } from "./processes.js";

export interface TempHome {
  dir: string;
  cleanup(): Promise<void>;
}

/** Create an isolated HOME/USERPROFILE under the OS temp directory (never the repo). */
export async function createTempHome(prefix: string): Promise<TempHome> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `plexus-e2e-${prefix}-`));
  return {
    dir,
    cleanup: async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          await fs.rm(dir, { recursive: true, force: true });
          return;
        } catch {
          await delay(200);
        }
      }
    },
  };
}

/**
 * Environment shared by E2E child processes.
 *
 * - Isolates HOME/USERPROFILE so no test touches the developer's real
 *   `~/.config/plexus/` or agent config.
 * - `PLEXUS_DETECT_CONFIG_ONLY=1` keeps agent detection on config paths instead
 *   of scanning the developer's PATH or /Applications.
 * - `GITHUB_TOKEN=test-token` prevents the `gh auth token` fallback from
 *   running.
 * - Removes `ELECTRON_RUN_AS_NODE`: some terminals/harnesses export it, which
 *   would make Electron behave as plain Node instead of launching the shell.
 */
export function buildIsolatedEnv(
  home: string,
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  Reflect.deleteProperty(env, "ELECTRON_RUN_AS_NODE");
  env.HOME = home;
  env.USERPROFILE = home;
  env.PLEXUS_DETECT_CONFIG_ONLY = "1";
  env.GITHUB_TOKEN = "test-token";
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) Reflect.deleteProperty(env, key);
    else env[key] = value;
  }
  return env;
}
