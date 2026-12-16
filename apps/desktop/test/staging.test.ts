import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectProductionDependencyCopies, stageDesktopRuntime } from "../src/staging.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, contents = ""): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents, "utf8");
}

function writeJson(filePath: string, value: unknown): void {
  writeFile(path.join(filePath, "package.json"), `${JSON.stringify(value, null, 2)}\n`);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("collectProductionDependencyCopies", () => {
  it("collects runtime dependencies, nested versions, and skips dev/peer/optional gaps", () => {
    const root = makeTempDir("plexus-deps-");
    const cliDir = path.join(root, "packages", "cli");
    writeJson(cliDir, {
      name: "plexus-agent-config",
      version: "1.2.3",
      dependencies: { alpha: "1", "@scope/beta": "1" },
    });

    const modules = path.join(root, "node_modules");
    writeJson(path.join(modules, "alpha"), {
      name: "alpha",
      dependencies: { gamma: "1" },
      optionalDependencies: { "optional-missing": "1" },
      devDependencies: { "dev-only": "1" },
      peerDependencies: { "peer-only": "1" },
    });
    writeFile(path.join(modules, "alpha", "index.js"), "export default 1;\n");
    writeJson(path.join(modules, "alpha", "node_modules", "gamma"), {
      name: "gamma",
      version: "2.0.0",
      dependencies: { alpha: "1" },
    });
    writeJson(path.join(modules, "@scope", "beta"), {
      name: "@scope/beta",
      dependencies: { gamma: "1" },
    });
    writeJson(path.join(modules, "gamma"), { name: "gamma", version: "1.0.0" });
    writeJson(path.join(modules, "dev-only"), { name: "dev-only" });
    writeJson(path.join(modules, "peer-only"), { name: "peer-only" });

    const copies = collectProductionDependencyCopies({
      packageDir: cliDir,
      nodeModulesRoot: modules,
    });
    const targets = Object.fromEntries(copies.map((copy) => [copy.target, copy.source]));

    expect(Object.keys(targets).sort()).toEqual([
      "@scope/beta",
      "alpha",
      "alpha/node_modules/gamma",
      "gamma",
    ]);
    expect(targets.alpha).toBe(realpathSync(path.join(modules, "alpha")));
    expect(targets["@scope/beta"]).toBe(realpathSync(path.join(modules, "@scope", "beta")));
    expect(targets["alpha/node_modules/gamma"]).toBe(
      realpathSync(path.join(modules, "alpha", "node_modules", "gamma")),
    );
    expect(targets.gamma).toBe(realpathSync(path.join(modules, "gamma")));
  });

  it("throws when a required production dependency is missing", () => {
    const root = makeTempDir("plexus-deps-missing-");
    const cliDir = path.join(root, "packages", "cli");
    writeJson(cliDir, {
      name: "plexus-agent-config",
      dependencies: { "not-installed": "1" },
    });
    mkdirSync(path.join(root, "node_modules"), { recursive: true });

    expect(() =>
      collectProductionDependencyCopies({
        packageDir: cliDir,
        nodeModulesRoot: path.join(root, "node_modules"),
      }),
    ).toThrow(/not-installed/);
  });
});

describe("stageDesktopRuntime", () => {
  function createRepoFixture(): { repoRoot: string; appDir: string; stageDir: string } {
    const repoRoot = makeTempDir("plexus-stage-repo-");
    const appDir = path.join(repoRoot, "apps", "desktop");
    mkdirSync(appDir, { recursive: true });

    writeJson(path.join(repoRoot, "packages", "cli"), {
      name: "plexus-agent-config",
      version: "1.2.3",
      type: "module",
      main: "dist/bin.js",
      bin: { plexus: "dist/bin.js" },
      license: "Apache-2.0",
      dependencies: { "runtime-dep": "1", "@next/swc-fake": "1" },
      devDependencies: { "dev-dep": "1" },
    });
    writeFile(path.join(repoRoot, "packages", "cli", "dist", "bin.js"), "// cli\n");
    writeFile(path.join(repoRoot, "packages", "cli", "dist", "bin.js.map"), "{}\n");
    writeFile(path.join(repoRoot, "packages", "cli", "dist", "bin.d.ts"), "// types\n");

    writeJson(path.join(repoRoot, "packages", "core"), {
      name: "plexus-agent-config-core",
      version: "1.2.3",
      type: "module",
      main: "dist/index.js",
    });
    writeFile(path.join(repoRoot, "packages", "core", "dist", "index.js"), "// core\n");
    writeFile(path.join(repoRoot, "packages", "core", "dist", "index.d.ts"), "// types\n");
    writeFile(path.join(repoRoot, "packages", "core", "dist", "index.js.map"), "{}\n");

    const webDir = path.join(repoRoot, "apps", "web");
    writeJson(webDir, { name: "plexus-agent-config-web", version: "1.2.3" });
    writeFile(path.join(webDir, "next.config.mjs"), "export default {};\n");
    writeFile(path.join(webDir, "public", "favicon.svg"), "<svg></svg>\n");
    writeFile(path.join(webDir, ".next", "BUILD_ID"), "build-123\n");
    writeFile(path.join(webDir, ".next", "required-server-files.json"), "{}\n");
    writeFile(path.join(webDir, ".next", "server", "app", "page.js"), "// page\n");
    writeFile(path.join(webDir, ".next", "server", "app", "page.js.map"), "{}\n");
    writeFile(path.join(webDir, ".next", "server", "app-paths-manifest.json"), "{}\n");
    writeFile(path.join(webDir, ".next", "static", "chunks", "main.js"), "// chunk\n");
    writeFile(path.join(webDir, ".next", "cache", "webpack", "huge.bin"), "cache\n");
    writeFile(path.join(webDir, ".next", "types", "routes.d.ts"), "// types\n");
    writeFile(path.join(webDir, ".next", "trace"), "trace\n");

    const modules = path.join(repoRoot, "node_modules");
    writeJson(path.join(modules, "runtime-dep"), {
      name: "runtime-dep",
      dependencies: { "nested-dep": "1" },
    });
    writeFile(path.join(modules, "runtime-dep", "index.js"), "// runtime dep\n");
    writeFile(path.join(modules, "runtime-dep", "index.js.map"), "{}\n");
    writeFile(path.join(modules, "runtime-dep", "index.d.ts"), "// types\n");
    writeFile(path.join(modules, "runtime-dep", "LICENSE"), "MIT\n");
    writeJson(path.join(modules, "@next", "swc-fake"), { name: "@next/swc-fake" });
    writeFile(path.join(modules, "@next", "swc-fake", "swc.node"), "binary\n");
    writeJson(path.join(modules, "runtime-dep", "node_modules", "nested-dep"), {
      name: "nested-dep",
    });
    writeFile(
      path.join(modules, "runtime-dep", "node_modules", "nested-dep", "index.js"),
      "// nested\n",
    );

    return {
      repoRoot,
      appDir,
      stageDir: path.join(appDir, ".packaging", "resources", "plexus"),
    };
  }

  it("stages the CLI, web build, workspace packages, and runtime dependencies", () => {
    const { repoRoot, appDir, stageDir } = createRepoFixture();
    const result = stageDesktopRuntime({ repoRoot, appDir });
    expect(result.stageDir).toBe(stageDir);

    expect(existsSync(path.join(stageDir, "dist", "bin.js"))).toBe(true);
    expect(existsSync(path.join(stageDir, "dist", "bin.js.map"))).toBe(false);
    expect(existsSync(path.join(stageDir, "dist", "bin.d.ts"))).toBe(false);
    const manifest = JSON.parse(readFileSync(path.join(stageDir, "package.json"), "utf8"));
    expect(manifest).toMatchObject({
      name: "plexus-agent-config",
      version: "1.2.3",
      type: "module",
      main: "dist/bin.js",
    });
    expect(manifest.devDependencies).toBeUndefined();

    expect(
      existsSync(path.join(stageDir, "node_modules/plexus-agent-config-core/dist/index.js")),
    ).toBe(true);
    expect(
      existsSync(path.join(stageDir, "node_modules/plexus-agent-config-core/dist/index.d.ts")),
    ).toBe(false);
    const webStage = path.join(stageDir, "node_modules", "plexus-agent-config-web");
    expect(existsSync(path.join(webStage, ".next", "BUILD_ID"))).toBe(true);
    expect(existsSync(path.join(webStage, ".next", "required-server-files.json"))).toBe(true);
    expect(existsSync(path.join(webStage, ".next", "server", "app", "page.js"))).toBe(true);
    expect(existsSync(path.join(webStage, ".next", "server", "app", "page.js.map"))).toBe(false);
    expect(existsSync(path.join(webStage, ".next", "static", "chunks", "main.js"))).toBe(true);
    expect(existsSync(path.join(webStage, "public", "favicon.svg"))).toBe(true);
    expect(existsSync(path.join(webStage, "next.config.mjs"))).toBe(true);
    expect(existsSync(path.join(webStage, "package.json"))).toBe(true);

    // Build caches and type-only output stay out of the shipped runtime.
    expect(existsSync(path.join(webStage, ".next", "cache"))).toBe(false);
    expect(existsSync(path.join(webStage, ".next", "types"))).toBe(false);
    expect(existsSync(path.join(webStage, ".next", "trace"))).toBe(false);

    expect(existsSync(path.join(stageDir, "node_modules", "runtime-dep", "index.js"))).toBe(true);
    expect(existsSync(path.join(stageDir, "node_modules", "runtime-dep", "LICENSE"))).toBe(true);
    expect(existsSync(path.join(stageDir, "node_modules", "runtime-dep", "index.js.map"))).toBe(
      false,
    );
    expect(existsSync(path.join(stageDir, "node_modules", "runtime-dep", "index.d.ts"))).toBe(
      false,
    );
    expect(
      existsSync(
        path.join(
          stageDir,
          "node_modules",
          "runtime-dep",
          "node_modules",
          "nested-dep",
          "index.js",
        ),
      ),
    ).toBe(true);
    // The dependency must not be duplicated inside a recursively copied package.
    expect(existsSync(path.join(stageDir, "node_modules", "dev-dep"))).toBe(false);
    // Optional SWC platform binaries are build-only for the production runtime.
    expect(existsSync(path.join(stageDir, "node_modules", "@next", "swc-fake"))).toBe(false);
  });

  it("replaces stale files from a previous staging run", () => {
    const { repoRoot, appDir, stageDir } = createRepoFixture();
    writeFile(path.join(stageDir, "stale.txt"), "old\n");
    stageDesktopRuntime({ repoRoot, appDir });
    expect(existsSync(path.join(stageDir, "stale.txt"))).toBe(false);
  });

  it("reports missing build outputs with the required build command", () => {
    const { repoRoot, appDir } = createRepoFixture();
    rmSync(path.join(repoRoot, "apps", "web", ".next", "BUILD_ID"));
    expect(() => stageDesktopRuntime({ repoRoot, appDir })).toThrow(/npm run build/);
  });
});
