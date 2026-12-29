import { chmodSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TauriArtifactError,
  collectReleaseArtifacts,
  describeCollectedArtifact,
  expectedReleaseArtifactNames,
  findTauriArtifactSource,
  planReleaseArtifacts,
} from "../src/artifacts.js";
import { resolveDesktopTarget } from "../src/targets.js";
import { cleanupTempDirs, makeTempDir, writeFile } from "./helpers.js";

afterEach(cleanupTempDirs);

describe("planReleaseArtifacts", () => {
  it("maps Tauri outputs to the existing release names for macOS arm64", () => {
    expect(planReleaseArtifacts({ version: "1.2.3", platform: "mac", arch: "arm64" })).toEqual([
      {
        kind: "dmg",
        source: "bundle/dmg/Plexus_1.2.3_aarch64.dmg",
        name: "Plexus-1.2.3-mac-arm64.dmg",
      },
      {
        kind: "mac-zip",
        source: "bundle/macos/Plexus.app",
        name: "Plexus-1.2.3-mac-arm64.zip",
      },
    ]);
  });

  it("maps Tauri outputs for macOS x64, Windows x64, and Linux x64", () => {
    const names = (platform: "mac" | "win" | "linux", arch: "arm64" | "x64") =>
      expectedReleaseArtifactNames("1.2.3", platform, arch);

    expect(names("mac", "x64")).toEqual([
      "Plexus-1.2.3-mac-x64.dmg",
      "Plexus-1.2.3-mac-x64.zip",
      "appcast-x64.xml",
    ]);
    expect(names("win", "x64")).toEqual(["Plexus-1.2.3-win-x64-setup.exe"]);
    expect(names("linux", "x64")).toEqual([
      "Plexus-1.2.3-linux-x86_64.AppImage",
      "Plexus-1.2.3-linux-amd64.deb",
    ]);

    expect(planReleaseArtifacts({ version: "1.2.3", platform: "mac", arch: "x64" })[0].source).toBe(
      "bundle/dmg/Plexus_1.2.3_x64.dmg",
    );
    expect(planReleaseArtifacts({ version: "1.2.3", platform: "win", arch: "x64" })[0].source).toBe(
      "bundle/nsis/Plexus_1.2.3_x64-setup.exe",
    );
    expect(
      planReleaseArtifacts({ version: "1.2.3", platform: "linux", arch: "x64" }).map(
        (item) => item.source,
      ),
    ).toEqual(["bundle/appimage/Plexus_1.2.3_amd64.AppImage", "bundle/deb/Plexus_1.2.3_amd64.deb"]);
  });

  it("matches the release asset names guarded by scripts/release-assets.mjs", async () => {
    const { expectedPlatformArtifacts } = await import("../../../scripts/release-assets.mjs");
    for (const [platform, arch] of [
      ["mac", "arm64"],
      ["mac", "x64"],
      ["win", "x64"],
      ["linux", "x64"],
    ] as const) {
      expect(expectedReleaseArtifactNames("4.5.6", platform, arch)).toEqual(
        expectedPlatformArtifacts("4.5.6", platform, arch),
      );
    }
  });

  it("plans unpacked smoke outputs for --dir", () => {
    expect(
      planReleaseArtifacts({ version: "1.2.3", platform: "mac", arch: "arm64", unpacked: true }),
    ).toEqual([{ kind: "app-dir", source: "bundle/macos/Plexus.app", name: "Plexus.app" }]);
    expect(
      planReleaseArtifacts({ version: "1.2.3", platform: "win", arch: "x64", unpacked: true }),
    ).toEqual([{ kind: "binary", source: "plexus.exe", name: "plexus.exe" }]);
    expect(
      planReleaseArtifacts({ version: "1.2.3", platform: "linux", arch: "x64", unpacked: true }),
    ).toEqual([{ kind: "binary", source: "plexus", name: "plexus" }]);
  });

  it("uses configured product and binary names for source paths but keeps Plexus release names", () => {
    const plan = planReleaseArtifacts({
      version: "1.2.3",
      platform: "win",
      arch: "x64",
      productName: "Plexus Desktop",
      binaryName: "plexus-desktop",
    });
    expect(plan).toEqual([
      {
        kind: "nsis",
        source: "bundle/nsis/Plexus Desktop_1.2.3_x64-setup.exe",
        name: "Plexus-1.2.3-win-x64-setup.exe",
      },
    ]);
    expect(
      planReleaseArtifacts({
        version: "1.2.3",
        platform: "win",
        arch: "x64",
        productName: "Plexus Desktop",
        binaryName: "plexus-desktop",
        unpacked: true,
      })[0].source,
    ).toBe("plexus-desktop.exe");
  });

  it("rejects unsupported targets before planning", () => {
    expect(() =>
      planReleaseArtifacts({ version: "1.2.3", platform: "win", arch: "arm64" }),
    ).toThrow(/Unsupported desktop target/);
  });
});

describe("findTauriArtifactSource", () => {
  const item = {
    kind: "deb" as const,
    source: "bundle/deb/Plexus_1.2.3_amd64.deb",
    name: "Plexus-1.2.3-linux-amd64.deb",
  };

  it("prefers the exact expected Tauri output path", () => {
    const root = makeTempDir("plexus-find-");
    const expected = path.join(root, "bundle", "deb", "Plexus_1.2.3_amd64.deb");
    writeFile(expected, "deb");

    expect(findTauriArtifactSource({ targetReleaseDir: root, item, version: "1.2.3" })).toEqual({
      path: expected,
      usedFallback: false,
    });
  });

  it("falls back to Tauri's product-name normalization for the same version", () => {
    const root = makeTempDir("plexus-find-fallback-");
    // A differently-normalized product name (space vs hyphen) avoids relying on
    // a case-sensitive filesystem, which macOS does not provide by default.
    const previewItem = {
      kind: "deb" as const,
      source: "bundle/deb/Plexus Preview_1.2.3_amd64.deb",
      name: "Plexus-1.2.3-linux-amd64.deb",
    };
    const fallback = path.join(root, "bundle", "deb", "plexus-preview_1.2.3_amd64.deb");
    writeFile(fallback, "deb");

    expect(
      findTauriArtifactSource({
        targetReleaseDir: root,
        item: previewItem,
        version: "1.2.3",
        productName: "Plexus Preview",
      }),
    ).toEqual({ path: fallback, usedFallback: true });
  });

  it("ignores stale artifacts from older versions", () => {
    const root = makeTempDir("plexus-find-stale-");
    writeFile(path.join(root, "bundle", "deb", "plexus_0.9.0_amd64.deb"), "old");

    expect(findTauriArtifactSource({ targetReleaseDir: root, item, version: "1.2.3" })).toBeNull();
  });

  it("uses the configured product name to disambiguate candidates", () => {
    const root = makeTempDir("plexus-find-multi-");
    const previewItem = {
      kind: "deb" as const,
      source: "bundle/deb/Plexus Preview_1.2.3_amd64.deb",
      name: "Plexus-1.2.3-linux-amd64.deb",
    };
    const preferred = path.join(root, "bundle", "deb", "plexus-preview_1.2.3_amd64.deb");
    writeFile(preferred, "deb");
    writeFile(path.join(root, "bundle", "deb", "fork_1.2.3_amd64.deb"), "other");

    expect(
      findTauriArtifactSource({
        targetReleaseDir: root,
        item: previewItem,
        version: "1.2.3",
        productName: "Plexus Preview",
      })?.path,
    ).toBe(preferred);
  });

  it("returns null for ambiguous candidates without a product-name match", () => {
    const root = makeTempDir("plexus-find-ambiguous-");
    writeFile(path.join(root, "bundle", "deb", "alpha_1.2.3_amd64.deb"), "a");
    writeFile(path.join(root, "bundle", "deb", "beta_1.2.3_amd64.deb"), "b");

    expect(findTauriArtifactSource({ targetReleaseDir: root, item, version: "1.2.3" })).toBeNull();
  });

  it("finds a mac .app bundle via fallback when the expected name differs", () => {
    const root = makeTempDir("plexus-find-app-");
    const appDir = path.join(root, "bundle", "macos", "Plexus Preview.app");
    writeFile(path.join(appDir, "Contents", "Info.plist"), "plist");

    expect(
      findTauriArtifactSource({
        targetReleaseDir: root,
        item: { kind: "app-dir", source: "bundle/macos/Plexus.app", name: "Plexus.app" },
        version: "1.2.3",
        productName: "Plexus",
      }),
    ).toEqual({ path: appDir, usedFallback: true });
  });
});

describe("collectReleaseArtifacts", () => {
  it("copies macOS dmg and ditto-zips the .app under release names", () => {
    const root = makeTempDir("plexus-collect-mac-");
    const targetReleaseDir = path.join(root, "target-release");
    const releaseDir = path.join(root, "release");
    const target = resolveDesktopTarget("mac", "arm64");
    const dmgSource = path.join(targetReleaseDir, "bundle", "dmg", "Plexus_1.2.3_aarch64.dmg");
    const appDir = path.join(targetReleaseDir, "bundle", "macos", "Plexus.app");
    writeFile(dmgSource, "dmg-bytes");
    writeFile(path.join(appDir, "Contents", "Info.plist"), "plist");
    writeFile(path.join(appDir, "Contents", "MacOS", "plexus"), "binary");
    writeFile(path.join(releaseDir, "stale-old.dmg"), "old");

    const zipCalls: Array<{ appPath: string; zipPath: string }> = [];
    const artifacts = collectReleaseArtifacts({
      target,
      version: "1.2.3",
      targetReleaseDir,
      releaseDir,
      zipApp: (appPath, zipPath) => {
        zipCalls.push({ appPath, zipPath });
        writeFile(zipPath, "zip-bytes");
      },
    });

    expect(artifacts.map((artifact) => artifact.name)).toEqual([
      "Plexus-1.2.3-mac-arm64.dmg",
      "Plexus-1.2.3-mac-arm64.zip",
    ]);
    expect(artifacts.map((artifact) => artifact.kind)).toEqual(["dmg", "mac-zip"]);
    expect(readdirSync(releaseDir).sort()).toEqual([
      "Plexus-1.2.3-mac-arm64.dmg",
      "Plexus-1.2.3-mac-arm64.zip",
    ]);
    expect(readFileSync(path.join(releaseDir, "Plexus-1.2.3-mac-arm64.dmg"), "utf8")).toBe(
      "dmg-bytes",
    );
    expect(readFileSync(path.join(releaseDir, "Plexus-1.2.3-mac-arm64.zip"), "utf8")).toBe(
      "zip-bytes",
    );
    expect(zipCalls).toEqual([
      {
        appPath: appDir,
        zipPath: path.join(releaseDir, "Plexus-1.2.3-mac-arm64.zip"),
      },
    ]);
    expect(artifacts[0].bytes).toBe("dmg-bytes".length);
    expect(artifacts[1].bytes).toBe("zip-bytes".length);
    expect(describeCollectedArtifact(artifacts[0])).toBe("Plexus-1.2.3-mac-arm64.dmg (9 B)");
  });

  it("renames Windows NSIS and Linux AppImage/deb outputs", () => {
    const winRoot = makeTempDir("plexus-collect-win-");
    const winTargetReleaseDir = path.join(winRoot, "target-release");
    const winReleaseDir = path.join(winRoot, "release");
    writeFile(
      path.join(winTargetReleaseDir, "bundle", "nsis", "Plexus_1.2.3_x64-setup.exe"),
      "installer",
    );
    const winArtifacts = collectReleaseArtifacts({
      target: resolveDesktopTarget("win", "x64"),
      version: "1.2.3",
      targetReleaseDir: winTargetReleaseDir,
      releaseDir: winReleaseDir,
    });
    expect(winArtifacts.map((artifact) => artifact.name)).toEqual([
      "Plexus-1.2.3-win-x64-setup.exe",
    ]);
    expect(existsSync(path.join(winReleaseDir, "Plexus-1.2.3-win-x64-setup.exe"))).toBe(true);

    const linuxRoot = makeTempDir("plexus-collect-linux-");
    const linuxTargetReleaseDir = path.join(linuxRoot, "target-release");
    const linuxReleaseDir = path.join(linuxRoot, "release");
    // Tauri normalizes product names differently for some bundle types; the
    // fallback resolver should still pick these up for the current version.
    writeFile(
      path.join(linuxTargetReleaseDir, "bundle", "appimage", "plexus-preview_1.2.3_amd64.AppImage"),
      "appimage",
    );
    writeFile(
      path.join(linuxTargetReleaseDir, "bundle", "deb", "plexus-preview_1.2.3_amd64.deb"),
      "deb",
    );
    const logs: string[] = [];
    const linuxArtifacts = collectReleaseArtifacts({
      target: resolveDesktopTarget("linux", "x64"),
      version: "1.2.3",
      targetReleaseDir: linuxTargetReleaseDir,
      releaseDir: linuxReleaseDir,
      productName: "Plexus Preview",
      log: (message) => logs.push(message),
    });
    expect(linuxArtifacts.map((artifact) => artifact.name)).toEqual([
      "Plexus-1.2.3-linux-x86_64.AppImage",
      "Plexus-1.2.3-linux-amd64.deb",
    ]);
    expect(readdirSync(linuxReleaseDir).sort()).toEqual([
      "Plexus-1.2.3-linux-amd64.deb",
      "Plexus-1.2.3-linux-x86_64.AppImage",
    ]);
    expect(logs.join("\n")).toContain("using Tauri output");
  });

  it("copies the unpacked .app for macOS --dir without producing installers", () => {
    const root = makeTempDir("plexus-collect-dir-mac-");
    const targetReleaseDir = path.join(root, "target-release");
    const releaseDir = path.join(root, "release");
    const appDir = path.join(targetReleaseDir, "bundle", "macos", "Plexus.app");
    writeFile(path.join(appDir, "Contents", "Info.plist"), "plist");
    writeFile(path.join(appDir, "Contents", "MacOS", "plexus"), "binary");

    const artifacts = collectReleaseArtifacts({
      target: resolveDesktopTarget("mac", "arm64"),
      version: "1.2.3",
      targetReleaseDir,
      releaseDir,
      unpacked: true,
    });

    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      name: "Plexus.app",
      kind: "app-dir",
      directory: true,
    });
    expect(artifacts[0].bytes).toBeGreaterThan(0);
    expect(existsSync(path.join(releaseDir, "Plexus.app", "Contents", "Info.plist"))).toBe(true);
    expect(readdirSync(releaseDir)).toEqual(["Plexus.app"]);
  });

  it("copies and marks executable the unpacked Linux binary", () => {
    const root = makeTempDir("plexus-collect-dir-linux-");
    const targetReleaseDir = path.join(root, "target-release");
    const releaseDir = path.join(root, "release");
    writeFile(path.join(targetReleaseDir, "plexus"), "binary");

    const artifacts = collectReleaseArtifacts({
      target: resolveDesktopTarget("linux", "x64"),
      version: "1.2.3",
      targetReleaseDir,
      releaseDir,
      unpacked: true,
    });

    expect(artifacts[0]).toMatchObject({ name: "plexus", kind: "binary", directory: false });
    const binaryPath = path.join(releaseDir, "plexus");
    expect(readFileSync(binaryPath, "utf8")).toBe("binary");
    if (process.platform !== "win32") {
      expect(statSync(binaryPath).mode & 0o111).not.toBe(0);
    }
  });

  it("fails with the expected path when Tauri did not produce an artifact", () => {
    const root = makeTempDir("plexus-collect-missing-");
    const targetReleaseDir = path.join(root, "target-release");
    const releaseDir = path.join(root, "release");
    writeFile(path.join(targetReleaseDir, "bundle", "dmg", "Plexus_1.2.3_aarch64.dmg"), "dmg");

    let error: unknown;
    try {
      collectReleaseArtifacts({
        target: resolveDesktopTarget("mac", "arm64"),
        version: "1.2.3",
        targetReleaseDir,
        releaseDir,
        zipApp: () => undefined,
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(TauriArtifactError);
    const message = (error as Error).message;
    expect(message).toContain("did not produce the expected mac-zip artifact");
    expect(message).toContain(path.join("bundle", "macos", "Plexus.app"));
    expect(message).toContain(path.join("bundle", "macos"));
  });

  it("fails when the Tauri build output directory is missing", () => {
    const root = makeTempDir("plexus-collect-no-build-");
    expect(() =>
      collectReleaseArtifacts({
        target: resolveDesktopTarget("win", "x64"),
        version: "1.2.3",
        targetReleaseDir: path.join(root, "missing-target"),
        releaseDir: path.join(root, "release"),
      }),
    ).toThrow(/Tauri build output directory is missing/);
  });

  it("fails when the macOS zip step produces no file", () => {
    const root = makeTempDir("plexus-collect-empty-zip-");
    const targetReleaseDir = path.join(root, "target-release");
    const releaseDir = path.join(root, "release");
    writeFile(path.join(targetReleaseDir, "bundle", "dmg", "Plexus_1.2.3_aarch64.dmg"), "dmg");
    writeFile(
      path.join(targetReleaseDir, "bundle", "macos", "Plexus.app", "Contents", "Info.plist"),
      "plist",
    );

    expect(() =>
      collectReleaseArtifacts({
        target: resolveDesktopTarget("mac", "arm64"),
        version: "1.2.3",
        targetReleaseDir,
        releaseDir,
        zipApp: () => undefined,
      }),
    ).toThrow(/macOS zip Plexus-1\.2\.3-mac-arm64\.zip is missing/);
  });
});
