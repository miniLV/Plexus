import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_ICON_FILE,
  resolveAppIconPath,
  resolveAssetsDir,
  trayIconForPlatform,
} from "../src/assets.js";

describe("trayIconForPlatform", () => {
  it("uses a template image in the macOS menu bar", () => {
    expect(trayIconForPlatform("darwin")).toEqual({ file: "trayTemplate.png", template: true });
  });

  it("uses a color tray icon on Windows and Linux", () => {
    expect(trayIconForPlatform("win32")).toEqual({ file: "tray.png", template: false });
    expect(trayIconForPlatform("linux")).toEqual({ file: "tray.png", template: false });
  });

  it("falls back to the color icon on unknown platforms", () => {
    expect(trayIconForPlatform("freebsd")).toEqual({ file: "tray.png", template: false });
  });
});

describe("resolveAssetsDir", () => {
  const base = {
    resourcesPath: "/app/Resources",
    appPath: "/app/app.asar",
    moduleDir: "/repo/apps/desktop/dist",
  };

  it("resolves dev assets next to the compiled main process", () => {
    const expected = path.resolve("/repo/apps/desktop/dist", "..", "assets");
    expect(
      resolveAssetsDir({
        ...base,
        isPackaged: false,
        exists: (candidate) => candidate === expected,
      }),
    ).toBe(expected);
  });

  it("prefers resources/assets in packaged builds", () => {
    const expected = path.join("/app/Resources", "assets");
    expect(
      resolveAssetsDir({
        ...base,
        isPackaged: true,
        exists: (candidate) => candidate === expected || candidate === base.appPath,
      }),
    ).toBe(expected);
  });

  it("falls back to app path assets when resources lacks them", () => {
    const expected = path.join("/app/app.asar", "assets");
    expect(
      resolveAssetsDir({
        ...base,
        isPackaged: true,
        exists: (candidate) => candidate === expected,
      }),
    ).toBe(expected);
  });

  it("returns the first candidate as a deterministic fallback when none exist", () => {
    expect(
      resolveAssetsDir({
        ...base,
        isPackaged: true,
        exists: () => false,
      }),
    ).toBe(path.join("/app/Resources", "assets"));
  });
});

describe("resolveAppIconPath", () => {
  it("points at the bundled app icon", () => {
    expect(resolveAppIconPath("/assets")).toBe(path.join("/assets", APP_ICON_FILE));
  });
});

describe("bundled icon assets", () => {
  const assetsDir = path.resolve(import.meta.dirname, "../assets");
  const out =
    process.platform === "darwin"
      ? ["trayTemplate.png", "trayTemplate@2x.png"]
      : ["tray.png", "tray@2x.png"];
  const required = [...out, "tray.png", APP_ICON_FILE];
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  for (const file of required) {
    it(`ships a valid PNG for ${file}`, () => {
      const filePath = path.join(assetsDir, file);
      expect(existsSync(filePath)).toBe(true);
      const bytes = readFileSync(filePath);
      expect(bytes.subarray(0, 8).equals(pngSignature)).toBe(true);
      expect(bytes.length).toBeGreaterThan(100);
    });
  }
});
