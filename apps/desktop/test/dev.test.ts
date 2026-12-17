import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildDevEnvironment, buildTauriDevArgs } from "../src/dev.js";

describe("buildDevEnvironment", () => {
  it("sets PLEXUS_DESKTOP_RUNTIME_DIR and PLEXUS_DESKTOP_NODE_BIN to absolute paths", () => {
    const env = buildDevEnvironment({
      baseEnv: { PATH: "/usr/bin", HOME: "/Users/example" },
      stageDir: "src-tauri/resources/plexus",
      nodeBinaryPath: "src-tauri/binaries/node-aarch64-apple-darwin",
    });

    expect(env.PLEXUS_DESKTOP_RUNTIME_DIR).toBe(path.resolve("src-tauri/resources/plexus"));
    expect(env.PLEXUS_DESKTOP_NODE_BIN).toBe(
      path.resolve("src-tauri/binaries/node-aarch64-apple-darwin"),
    );
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/Users/example");
  });

  it("overrides inherited Plexus overrides and does not mutate the base environment", () => {
    const baseEnv = {
      PLEXUS_DESKTOP_RUNTIME_DIR: "/old/runtime",
      PLEXUS_DESKTOP_NODE_BIN: "/old/node",
      PLEXUS_PORT: "7788",
    };
    const env = buildDevEnvironment({
      baseEnv,
      stageDir: "/new/runtime",
      nodeBinaryPath: "/new/node",
      port: 7799,
      logDir: "/tmp/plexus-dev-logs",
    });

    expect(env.PLEXUS_DESKTOP_RUNTIME_DIR).toBe(path.resolve("/new/runtime"));
    expect(env.PLEXUS_DESKTOP_NODE_BIN).toBe(path.resolve("/new/node"));
    expect(env.PLEXUS_PORT).toBe("7799");
    expect(env.PLEXUS_DESKTOP_LOG_DIR).toBe(path.resolve("/tmp/plexus-dev-logs"));
    expect(baseEnv.PLEXUS_DESKTOP_RUNTIME_DIR).toBe("/old/runtime");
    expect(baseEnv.PLEXUS_DESKTOP_NODE_BIN).toBe("/old/node");
  });

  it("preserves an inherited PLEXUS_PORT when no port override is given", () => {
    const env = buildDevEnvironment({
      baseEnv: { PLEXUS_PORT: "7788" },
      stageDir: "/runtime",
      nodeBinaryPath: "/node",
    });
    expect(env.PLEXUS_PORT).toBe("7788");
  });
});

describe("buildTauriDevArgs", () => {
  it("runs `tauri dev` and forwards passthrough arguments", () => {
    expect(buildTauriDevArgs()).toEqual(["dev"]);
    expect(buildTauriDevArgs(["--no-watch", "--verbose"])).toEqual([
      "dev",
      "--no-watch",
      "--verbose",
    ]);
  });
});
