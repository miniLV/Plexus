import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STAGE_DIR,
  StageRuntimeError,
  findImageOptimizerPackages,
  pruneImageOptimizerPackages,
  stageDesktopRuntime,
  validateStagedRuntime,
} from "../src/staging.js";
import { cleanupTempDirs, makeTempDir, writeFile, writeJson } from "./helpers.js";

interface FixtureOptions {
  standalone?: boolean;
  serverEntry?: "monorepo" | "single-app" | "missing";
  nodeModules?: boolean;
  sharp?: boolean;
  staticDir?: boolean;
  publicDir?: boolean;
}

function createRepoFixture(options: FixtureOptions = {}) {
  const repoRoot = makeTempDir("plexus-stage-repo-");
  const appDir = path.join(repoRoot, "apps", "desktop");
  const webDir = path.join(repoRoot, "apps", "web");
  mkdirSync(appDir, { recursive: true });
  writeJson(path.join(webDir, "package.json"), {
    name: "plexus-agent-config-web",
    version: "1.2.3",
  });

  // Canonical build outputs that staging overlays onto the standalone tree.
  writeFile(path.join(webDir, ".next", "BUILD_ID"), "build-123\n");
  writeFile(path.join(webDir, ".next", "static", "chunks", "app.js"), "canonical-static");
  writeFile(path.join(webDir, ".next", "static", "css", "app.css"), "canonical-css");
  writeFile(path.join(webDir, "public", "favicon.svg"), "<svg/>");
  writeFile(path.join(webDir, "public", "architecture", "map.html"), "map");

  const standaloneDir = path.join(webDir, ".next", "standalone");
  if (options.standalone !== false) {
    if (options.serverEntry === "single-app") {
      writeFile(path.join(standaloneDir, "server.js"), "// single-app standalone server\n");
    } else if (options.serverEntry !== "missing") {
      writeFile(path.join(standaloneDir, "apps", "web", "server.js"), "// standalone server\n");
    }
    writeFile(path.join(standaloneDir, "apps", "web", ".next", "BUILD_ID"), "build-123\n");
    writeFile(
      path.join(standaloneDir, "apps", "web", ".next", "server", "app", "page.js"),
      "server-chunk",
    );
    writeJson(path.join(standaloneDir, "package.json"), { name: "plexus-agent-config-monorepo" });
    writeJson(path.join(standaloneDir, "apps", "web", "package.json"), {
      name: "plexus-agent-config-web",
    });

    if (options.nodeModules !== false) {
      writeJson(path.join(standaloneDir, "node_modules", "next", "package.json"), {
        name: "next",
        version: "16.0.0",
      });
      writeFile(path.join(standaloneDir, "node_modules", "next", "dist", "index.js"), "next");
      writeFile(path.join(standaloneDir, "node_modules", "react", "index.js"), "react");
      if (options.sharp !== false) {
        writeFile(path.join(standaloneDir, "node_modules", "sharp", "lib", "index.js"), "sharp");
        writeFile(
          path.join(standaloneDir, "node_modules", "@img", "sharp-darwin-arm64", "index.js"),
          "img",
        );
        writeFile(path.join(standaloneDir, "node_modules", "@img", "colour", "index.js"), "colour");
        writeFile(
          path.join(standaloneDir, "node_modules", "next", "node_modules", "sharp", "index.js"),
          "nested-sharp",
        );
      }
    }

    // Build leftovers that the overlay/clean stage must discard.
    writeFile(path.join(standaloneDir, "apps", "web", ".next", "static", "stale.js"), "stale");
    writeFile(
      path.join(standaloneDir, "apps", "web", "public", "public", "favicon.svg"),
      "nested-public",
    );
    writeFile(path.join(standaloneDir, "apps", "web", "public", "stale-public.txt"), "stale");
  }

  if (options.staticDir === false) {
    rmSync(path.join(webDir, ".next", "static"), { recursive: true, force: true });
  }
  if (options.publicDir === false) {
    rmSync(path.join(webDir, "public"), { recursive: true, force: true });
  }

  return { repoRoot, appDir, webDir, stageDir: path.join(appDir, DEFAULT_STAGE_DIR) };
}

afterEach(cleanupTempDirs);

describe("stageDesktopRuntime", () => {
  it("stages the monorepo standalone tree, overlays static/public, and prunes sharp/@img", () => {
    const fixture = createRepoFixture();
    mkdirSync(fixture.stageDir, { recursive: true });
    writeFile(path.join(fixture.stageDir, "stale-from-previous-run.txt"), "old");
    const logs: string[] = [];

    const result = stageDesktopRuntime({
      repoRoot: fixture.repoRoot,
      appDir: fixture.appDir,
      log: (message) => logs.push(message),
    });

    expect(result.stageDir).toBe(fixture.stageDir);
    expect(result.files).toBeGreaterThan(0);
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.pruned).toEqual([
      "node_modules/@img",
      "node_modules/next/node_modules/sharp",
      "node_modules/sharp",
    ]);

    const staged = (relativePath: string) =>
      path.join(fixture.stageDir, ...relativePath.split("/"));

    for (const required of [
      "apps/web/server.js",
      "apps/web/.next/BUILD_ID",
      "apps/web/.next/server/app/page.js",
      "apps/web/.next/static/chunks/app.js",
      "apps/web/.next/static/css/app.css",
      "apps/web/public/favicon.svg",
      "apps/web/public/architecture/map.html",
      "node_modules/next/package.json",
      "node_modules/next/dist/index.js",
      "node_modules/react/index.js",
      "package.json",
    ]) {
      expect(existsSync(staged(required)), required).toBe(true);
    }

    // Overlays replace stale standalone copies instead of nesting or merging.
    expect(existsSync(staged("apps/web/.next/static/stale.js"))).toBe(false);
    expect(existsSync(staged("apps/web/public/public"))).toBe(false);
    expect(existsSync(staged("apps/web/public/stale-public.txt"))).toBe(false);
    expect(existsSync(staged("stale-from-previous-run.txt"))).toBe(false);

    // image optimizer packages are gone from every node_modules level.
    expect(existsSync(staged("node_modules/sharp"))).toBe(false);
    expect(existsSync(staged("node_modules/@img"))).toBe(false);
    expect(existsSync(staged("node_modules/next/node_modules/sharp"))).toBe(false);

    // Staging never mutates the build output it copies from.
    expect(
      existsSync(
        path.join(
          fixture.webDir,
          ".next",
          "standalone",
          "node_modules",
          "sharp",
          "lib",
          "index.js",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          fixture.webDir,
          ".next",
          "standalone",
          "apps",
          "web",
          "public",
          "public",
          "favicon.svg",
        ),
      ),
    ).toBe(true);

    expect(logs.join("\n")).toContain("staged desktop runtime");
    expect(logs.join("\n")).toContain("pruned node_modules/@img");
    expect(logs.join("\n")).toContain("node_modules/sharp");
  });

  it("succeeds when the standalone output has no sharp/@img packages to prune", () => {
    const fixture = createRepoFixture({ sharp: false });
    const logs: string[] = [];

    const result = stageDesktopRuntime({
      repoRoot: fixture.repoRoot,
      appDir: fixture.appDir,
      log: (message) => logs.push(message),
    });

    expect(result.pruned).toEqual([]);
    expect(logs.join("\n")).toContain("no sharp/@img packages found");
    expect(existsSync(path.join(fixture.stageDir, "apps", "web", "server.js"))).toBe(true);
  });

  it("supports a custom stage directory", () => {
    const fixture = createRepoFixture();
    const customStageDir = path.join(fixture.appDir, "custom-stage", "plexus");

    const result = stageDesktopRuntime({
      repoRoot: fixture.repoRoot,
      appDir: fixture.appDir,
      stageDir: customStageDir,
    });

    expect(result.stageDir).toBe(customStageDir);
    expect(existsSync(path.join(customStageDir, "apps", "web", "server.js"))).toBe(true);
    expect(existsSync(fixture.stageDir)).toBe(false);
  });

  it("fails clearly when the standalone build is missing and leaves the old stage untouched", () => {
    const fixture = createRepoFixture({ standalone: false });
    mkdirSync(fixture.stageDir, { recursive: true });
    writeFile(path.join(fixture.stageDir, "keep.txt"), "old-stage");

    expect(() =>
      stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir }),
    ).toThrow(StageRuntimeError);
    expect(() =>
      stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir }),
    ).toThrow(/standalone output is missing[\s\S]*npm run build/);
    expect(existsSync(path.join(fixture.stageDir, "keep.txt"))).toBe(true);
  });

  it("explains the expected monorepo layout when standalone uses a single-app layout", () => {
    const fixture = createRepoFixture({ serverEntry: "single-app" });

    expect(() =>
      stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir }),
    ).toThrow(/single-app layout[\s\S]*apps\/web\/server\.js/);
  });

  it("reports a missing standalone server entry", () => {
    const fixture = createRepoFixture({ serverEntry: "missing" });

    expect(() =>
      stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir }),
    ).toThrow(/missing apps\/web\/server\.js/);
  });

  it("reports missing static assets, public assets, and standalone node_modules", () => {
    const noStatic = createRepoFixture({ staticDir: false });
    expect(() =>
      stageDesktopRuntime({ repoRoot: noStatic.repoRoot, appDir: noStatic.appDir }),
    ).toThrow(/static assets are missing/);

    const noPublic = createRepoFixture({ publicDir: false });
    expect(() =>
      stageDesktopRuntime({ repoRoot: noPublic.repoRoot, appDir: noPublic.appDir }),
    ).toThrow(/public assets are missing/);

    const noModules = createRepoFixture({ nodeModules: false });
    expect(() =>
      stageDesktopRuntime({ repoRoot: noModules.repoRoot, appDir: noModules.appDir }),
    ).toThrow(/no node_modules directory/);
  });
});

describe("image optimizer pruning helpers", () => {
  it("finds and removes top-level and nested sharp/@img packages only", () => {
    const root = makeTempDir("plexus-prune-");
    writeFile(path.join(root, "node_modules", "sharp", "index.js"), "sharp");
    writeFile(path.join(root, "node_modules", "@img", "sharp-darwin-arm64", "index.js"), "img");
    writeFile(
      path.join(root, "node_modules", "next", "node_modules", "sharp", "index.js"),
      "nested",
    );
    writeFile(path.join(root, "node_modules", "next", "index.js"), "next");
    writeFile(path.join(root, "node_modules", "react", "index.js"), "react");
    writeFile(path.join(root, "apps", "web", "server.js"), "server");

    expect(findImageOptimizerPackages(root)).toEqual([
      "node_modules/@img",
      "node_modules/next/node_modules/sharp",
      "node_modules/sharp",
    ]);

    expect(pruneImageOptimizerPackages(root)).toEqual([
      "node_modules/@img",
      "node_modules/next/node_modules/sharp",
      "node_modules/sharp",
    ]);
    expect(findImageOptimizerPackages(root)).toEqual([]);
    expect(existsSync(path.join(root, "node_modules", "next", "index.js"))).toBe(true);
    expect(existsSync(path.join(root, "node_modules", "react", "index.js"))).toBe(true);
    expect(existsSync(path.join(root, "apps", "web", "server.js"))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("prunes symlinked sharp packages", () => {
    const root = makeTempDir("plexus-prune-symlink-");
    const realSharp = path.join(root, "real-sharp");
    writeFile(path.join(realSharp, "index.js"), "sharp");
    writeFile(path.join(root, "node_modules", "next", "index.js"), "next");
    symlinkSync(realSharp, path.join(root, "node_modules", "sharp"), "dir");

    expect(findImageOptimizerPackages(root)).toEqual(["node_modules/sharp"]);
    expect(pruneImageOptimizerPackages(root)).toEqual(["node_modules/sharp"]);
    expect(existsSync(path.join(root, "node_modules", "sharp"))).toBe(false);
    expect(existsSync(path.join(root, "node_modules", "next", "index.js"))).toBe(true);
  });
});

describe("validateStagedRuntime", () => {
  it("accepts a valid staged tree and reports missing/empty/forbidden content", () => {
    const fixture = createRepoFixture();
    stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir });
    expect(() => validateStagedRuntime(fixture.stageDir)).not.toThrow();

    // Sharp re-appearing is rejected.
    writeFile(path.join(fixture.stageDir, "node_modules", "sharp", "index.js"), "sharp");
    expect(() => validateStagedRuntime(fixture.stageDir)).toThrow(
      /not pruned: node_modules\/sharp/,
    );
    rmSync(path.join(fixture.stageDir, "node_modules", "sharp"), { recursive: true, force: true });

    // Missing required file.
    rmSync(path.join(fixture.stageDir, "apps", "web", "server.js"));
    expect(() => validateStagedRuntime(fixture.stageDir)).toThrow(
      /missing required file apps\/web\/server\.js/,
    );
  });

  it("rejects an empty static directory", () => {
    const fixture = createRepoFixture();
    stageDesktopRuntime({ repoRoot: fixture.repoRoot, appDir: fixture.appDir });
    const staticDir = path.join(fixture.stageDir, "apps", "web", ".next", "static");
    for (const entry of readdirSync(staticDir)) {
      rmSync(path.join(staticDir, entry), { recursive: true, force: true });
    }
    expect(() => validateStagedRuntime(fixture.stageDir)).toThrow(/required directory is empty/);
  });
});
