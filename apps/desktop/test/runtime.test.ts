import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  buildServerLaunch,
  resolveCliEntry,
  resolveDesktopLaunchConfig,
  resolveDesktopUserDataDir,
  resolveLaunchMode,
  resolvePreferredPort,
} from "../src/runtime.js";

describe("resolvePreferredPort", () => {
  it("defaults to the Plexus port 7777", () => {
    expect(resolvePreferredPort(["electron", "."], {})).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(7777);
  });

  it("honors --port, --port=, and -p", () => {
    expect(resolvePreferredPort(["electron", ".", "--port", "7790"], {})).toBe(7790);
    expect(resolvePreferredPort(["electron", ".", "--port=7791"], {})).toBe(7791);
    expect(resolvePreferredPort(["electron", ".", "-p", "7792"], {})).toBe(7792);
  });

  it("honors PLEXUS_PORT and lets an explicit flag win", () => {
    expect(resolvePreferredPort(["electron", "."], { PLEXUS_PORT: "7800" })).toBe(7800);
    expect(resolvePreferredPort(["electron", ".", "--port", "7801"], { PLEXUS_PORT: "7800" })).toBe(
      7801,
    );
  });

  it("ignores invalid ports instead of crashing", () => {
    expect(resolvePreferredPort(["electron", ".", "--port", "abc"], {})).toBe(7777);
    expect(resolvePreferredPort(["electron", ".", "--port", "0"], {})).toBe(7777);
    expect(resolvePreferredPort(["electron", ".", "--port", "70000"], {})).toBe(7777);
    expect(resolvePreferredPort([], { PLEXUS_PORT: "nope" })).toBe(7777);
  });
});

describe("resolveLaunchMode", () => {
  it("defaults to auto so a production build is preferred", () => {
    expect(resolveLaunchMode(["electron", "."], {})).toBe("auto");
  });

  it("uses development mode for --dev or PLEXUS_DESKTOP_MODE=dev", () => {
    expect(resolveLaunchMode(["electron", ".", "--dev"], {})).toBe("dev");
    expect(resolveLaunchMode(["electron", "."], { PLEXUS_DESKTOP_MODE: "dev" })).toBe("dev");
    expect(resolveLaunchMode(["electron", "."], { PLEXUS_DESKTOP_MODE: "DEV" })).toBe("dev");
  });

  it("does not treat unrelated flags as dev mode", () => {
    expect(resolveLaunchMode(["electron", ".", "--devtools"], {})).toBe("auto");
    expect(resolveLaunchMode(["electron", "."], { PLEXUS_DESKTOP_MODE: "production" })).toBe(
      "auto",
    );
  });
});

describe("resolveDesktopLaunchConfig", () => {
  it("combines port, mode, and the optional PLEXUS_NODE_BIN override", () => {
    expect(
      resolveDesktopLaunchConfig(["electron", ".", "--dev", "--port", "7790"], {
        PLEXUS_NODE_BIN: "/opt/node/bin/node",
      }),
    ).toEqual({ preferredPort: 7790, mode: "dev", nodeBin: "/opt/node/bin/node" });
  });

  it("leaves nodeBin undefined when no override is set", () => {
    expect(resolveDesktopLaunchConfig(["electron", "."], {})).toEqual({
      preferredPort: DEFAULT_PORT,
      mode: "auto",
      nodeBin: undefined,
    });
  });

  it("ignores dev mode in packaged builds, which only ship production output", () => {
    expect(
      resolveDesktopLaunchConfig(["electron", ".", "--dev"], {}, { isPackaged: true }),
    ).toEqual({ preferredPort: DEFAULT_PORT, mode: "auto", nodeBin: undefined });
    expect(
      resolveDesktopLaunchConfig(
        ["electron", "."],
        { PLEXUS_DESKTOP_MODE: "dev" },
        { isPackaged: true },
      ).mode,
    ).toBe("auto");
    expect(
      resolveDesktopLaunchConfig(["electron", ".", "--dev"], {}, { isPackaged: false }).mode,
    ).toBe("dev");
  });
});

describe("resolveDesktopUserDataDir", () => {
  it("keeps Electron user data under the Plexus-owned config root", () => {
    expect(resolveDesktopUserDataDir("/home/ada")).toBe(
      path.join("/home/ada", ".config", "plexus", "desktop"),
    );
  });
});

describe("resolveCliEntry", () => {
  it("honors an explicit PLEXUS_CLI_BIN override", () => {
    expect(
      resolveCliEntry({
        env: { PLEXUS_CLI_BIN: "/opt/plexus/bin.js" },
        resolvePackage: () => {
          throw new Error("should not resolve package when override is set");
        },
      }),
    ).toBe(path.resolve("/opt/plexus/bin.js"));
  });

  it("resolves the workspace plexus-agent-config package entry by default", () => {
    const resolvePackage = vi.fn(() => "/repo/packages/cli/dist/bin.js");
    expect(resolveCliEntry({ env: {}, resolvePackage })).toBe("/repo/packages/cli/dist/bin.js");
    expect(resolvePackage).toHaveBeenCalledWith("plexus-agent-config");
  });

  it("throws an actionable message when the CLI is not built", () => {
    expect(() =>
      resolveCliEntry({
        env: {},
        resolvePackage: () => {
          throw new Error("Cannot find module 'plexus-agent-config'");
        },
      }),
    ).toThrow(/PLEXUS_CLI_BIN|build:cli|plexus-agent-config/);
  });
});

describe("resolveCliEntry in packaged builds", () => {
  const resourcesPath = "/Applications/Plexus.app/Contents/Resources";
  const bundledCli = path.join(resourcesPath, "plexus", "dist", "bin.js");

  it("uses the bundled CLI under resources/plexus instead of node_modules", () => {
    const resolvePackage = vi.fn(() => {
      throw new Error("should not resolve the workspace package in a packaged build");
    });
    expect(
      resolveCliEntry({
        env: {},
        isPackaged: true,
        resourcesPath,
        resolvePackage,
        exists: (candidate) => candidate === bundledCli,
      }),
    ).toBe(bundledCli);
    expect(resolvePackage).not.toHaveBeenCalled();
  });

  it("honors an explicit PLEXUS_CLI_BIN override in packaged builds too", () => {
    expect(
      resolveCliEntry({
        env: { PLEXUS_CLI_BIN: "/opt/plexus/bin.js" },
        isPackaged: true,
        resourcesPath,
        exists: () => false,
      }),
    ).toBe(path.resolve("/opt/plexus/bin.js"));
  });

  it("throws an actionable error when the bundled CLI is missing", () => {
    expect(() =>
      resolveCliEntry({
        env: {},
        isPackaged: true,
        resourcesPath,
        exists: () => false,
      }),
    ).toThrow(/bundled Plexus CLI[\s\S]*plexus[/\\]dist[/\\]bin\.js/);
  });

  it("keeps resolving the workspace package outside packaged builds", () => {
    const resolvePackage = vi.fn(() => "/repo/packages/cli/dist/bin.js");
    expect(
      resolveCliEntry({
        env: {},
        isPackaged: false,
        resourcesPath,
        resolvePackage,
        exists: () => false,
      }),
    ).toBe("/repo/packages/cli/dist/bin.js");
  });
});

describe("buildServerLaunch", () => {
  it("starts the existing CLI dashboard on loopback and passes the port", () => {
    const launch = buildServerLaunch({
      cliEntry: "/repo/packages/cli/dist/bin.js",
      port: 7790,
      isElectron: false,
      baseEnv: { PATH: "/usr/bin" },
    });

    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual([
      "/repo/packages/cli/dist/bin.js",
      "start",
      "-p",
      "7790",
      "--host",
      "127.0.0.1",
    ]);
    expect(launch.env).toMatchObject({
      PATH: "/usr/bin",
      PORT: "7790",
      PLEXUS_PORT: "7790",
    });
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("runs the CLI through Electron-as-node when the shell runs under Electron", () => {
    const launch = buildServerLaunch({
      cliEntry: "/repo/packages/cli/dist/bin.js",
      port: 7790,
      isElectron: true,
      baseEnv: {},
    });
    expect(launch.command).toBe(process.execPath);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("can force development mode for desktop dev", () => {
    const launch = buildServerLaunch({
      cliEntry: "/cli.js",
      port: 7791,
      mode: "dev",
      isElectron: false,
      baseEnv: {},
    });
    expect(launch.args).toEqual(["/cli.js", "start", "-p", "7791", "--host", "127.0.0.1", "--dev"]);
  });

  it("can force production mode", () => {
    const launch = buildServerLaunch({
      cliEntry: "/cli.js",
      port: 7792,
      mode: "prod",
      isElectron: false,
      baseEnv: {},
    });
    expect(launch.args).toEqual([
      "/cli.js",
      "start",
      "-p",
      "7792",
      "--host",
      "127.0.0.1",
      "--prod",
    ]);
  });

  it("supports an explicit Node binary for the server process", () => {
    const launch = buildServerLaunch({
      cliEntry: "/cli.js",
      port: 7793,
      isElectron: true,
      nodeBin: "/usr/local/bin/node",
      baseEnv: { ELECTRON_RUN_AS_NODE: "1" },
    });
    expect(launch.command).toBe("/usr/local/bin/node");
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("passes a custom web directory through to the CLI", () => {
    const launch = buildServerLaunch({
      cliEntry: "/cli.js",
      port: 7794,
      webDir: "/Applications/Plexus/resources/web",
      baseEnv: {},
    });
    expect(launch.env.PLEXUS_WEB_DIR).toBe("/Applications/Plexus/resources/web");
  });

  it("does not mutate the parent environment", () => {
    const baseEnv = { PATH: "/usr/bin" };
    buildServerLaunch({ cliEntry: "/cli.js", port: 7795, baseEnv });
    expect(baseEnv).toEqual({ PATH: "/usr/bin" });
  });
});
