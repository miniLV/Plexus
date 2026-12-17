import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { bumpVersions } from "./bump.mjs";
import {
  CARGO_LOCKFILE,
  CARGO_MANIFEST,
  INTERNAL_PINS,
  LOCKFILE,
  RELEASE_FILES,
  ROOT_MANIFEST,
  VERSIONED_MANIFESTS,
  WORKSPACE_MANIFESTS,
  findInternalPinMismatches,
  findVersionDrift,
  readCargoPackageVersion,
  readManifest,
  readWorkspaceVersions,
} from "./version-files.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const tempDirs = [];
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeJson(root, rel, value) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeText(root, rel, text) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

describe("workspace version manifest list", () => {
  it("covers every workspace declared in the root package.json", () => {
    const rootPkg = JSON.parse(readFileSync(resolve(ROOT, ROOT_MANIFEST), "utf8"));
    const discovered = [];
    for (const pattern of rootPkg.workspaces ?? []) {
      const parent = pattern.replace(/\/\*$/, "");
      const base = resolve(ROOT, parent);
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifest = `${parent}/${entry.name}/package.json`;
        try {
          readFileSync(resolve(ROOT, manifest));
          discovered.push(manifest);
        } catch {
          // workspace directory without a manifest
        }
      }
    }

    expect(discovered).toContain("apps/desktop/package.json");
    expect(new Set(VERSIONED_MANIFESTS)).toEqual(new Set([ROOT_MANIFEST, ...discovered]));
    expect(new Set(WORKSPACE_MANIFESTS)).toEqual(new Set(discovered));
  });

  it("keeps every workspace on the root version in this repository", () => {
    const { rootVersion, drift } = findVersionDrift(ROOT);
    expect(drift).toEqual([]);
    expect(rootVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readWorkspaceVersions(ROOT).map(([, version]) => version)).toEqual(
      VERSIONED_MANIFESTS.map(() => rootVersion),
    );
  });

  it("keeps internal workspace pins on the root version in this repository", () => {
    const rootVersion = readManifest(ROOT, ROOT_MANIFEST).version;
    expect(findInternalPinMismatches(ROOT, rootVersion)).toEqual([]);
    expect(INTERNAL_PINS).toContainEqual(
      expect.objectContaining({
        manifest: "apps/web/package.json",
        dependency: "plexus-agent-config-core",
      }),
    );
    expect(
      INTERNAL_PINS.some(
        (pin) =>
          pin.manifest === "apps/desktop/package.json" && pin.dependency === "plexus-agent-config",
      ),
    ).toBe(false);
  });

  it("includes the desktop manifest and Tauri Cargo files in release version files", () => {
    expect(RELEASE_FILES).toContain("apps/desktop/package.json");
    expect(RELEASE_FILES).toContain(LOCKFILE);
    expect(RELEASE_FILES).toContain(CARGO_MANIFEST);
    expect(RELEASE_FILES).toContain(CARGO_LOCKFILE);
    for (const manifest of VERSIONED_MANIFESTS) {
      expect(RELEASE_FILES).toContain(manifest);
    }
  });
});

describe("Cargo version sync", () => {
  it("reports a stale Cargo manifest version as drift", () => {
    const root = createBumpFixture();
    const cargo = readFileSync(join(root, CARGO_MANIFEST), "utf8").replace(
      'version = "1.2.3"',
      'version = "1.2.2"',
    );
    writeText(root, CARGO_MANIFEST, cargo);

    expect(findVersionDrift(root).drift).toEqual([
      {
        manifest: CARGO_MANIFEST,
        actual: "1.2.2",
        expected: "1.2.3",
      },
    ]);
    expect(() => bumpVersions({ root, log: () => {} })).toThrow(
      /version drift: apps\/desktop\/src-tauri\/Cargo\.toml is 1\.2\.2/,
    );
  });

  it("refuses to bump when Cargo.lock has no matching desktop package", () => {
    const root = createBumpFixture();
    writeText(root, CARGO_LOCKFILE, "# empty lockfile\nversion = 4\n");
    expect(() => bumpVersions({ root, log: () => {} })).toThrow(
      /could not find \[\[package\]\] plexus version in apps\/desktop\/src-tauri\/Cargo\.lock/,
    );
  });
});

describe("findInternalPinMismatches", () => {
  it("can skip pins whose manifest is absent when verifying an older tag", () => {
    const root = makeTempDir("plexus-pin-skip-");
    writeJson(root, "package.json", { name: "root", version: "1.0.0" });
    writeJson(root, "apps/web/package.json", {
      name: "plexus-agent-config-web",
      version: "1.0.0",
      dependencies: { "plexus-agent-config-core": "1.0.0" },
    });
    writeJson(root, "packages/core/package.json", {
      name: "plexus-agent-config-core",
      version: "1.0.0",
    });
    expect(findInternalPinMismatches(root, "1.0.0", { skipMissingManifests: true })).toEqual([]);
    expect(() => findInternalPinMismatches(root, "1.0.0")).toThrow();
  });
});

describe("findVersionDrift", () => {
  it("reports a stale desktop manifest version", () => {
    const root = makeTempDir("plexus-version-drift-");
    writeJson(root, "package.json", { name: "root", version: "1.2.3" });
    writeJson(root, "apps/web/package.json", { name: "web", version: "1.2.3" });
    writeJson(root, "apps/desktop/package.json", { name: "desktop", version: "1.2.2" });
    writeJson(root, "packages/core/package.json", { name: "core", version: "1.2.3" });
    writeJson(root, "packages/cli/package.json", { name: "cli", version: "1.2.3" });

    expect(findVersionDrift(root).drift).toEqual([
      { manifest: "apps/desktop/package.json", actual: "1.2.2", expected: "1.2.3" },
    ]);
  });
});

function createBumpFixture() {
  const root = makeTempDir("plexus-bump-");
  writeJson(root, "package.json", {
    name: "plexus-agent-config-monorepo",
    version: "1.2.3",
    private: true,
    workspaces: ["apps/*", "packages/*"],
  });
  writeJson(root, "apps/web/package.json", {
    name: "plexus-agent-config-web",
    version: "1.2.3",
    dependencies: { "plexus-agent-config-core": "1.2.3" },
  });
  writeJson(root, "apps/desktop/package.json", {
    name: "plexus-agent-config-desktop",
    version: "1.2.3",
    devDependencies: { "@tauri-apps/cli": "^2.13.1" },
  });
  writeJson(root, "packages/core/package.json", {
    name: "plexus-agent-config-core",
    version: "1.2.3",
  });
  writeJson(root, "packages/cli/package.json", {
    name: "plexus-agent-config",
    version: "1.2.3",
    devDependencies: {
      "plexus-agent-config-core": "1.2.3",
      "plexus-agent-config-web": "1.2.3",
    },
  });
  writeText(
    root,
    CARGO_MANIFEST,
    `[package]
name = "plexus"
version = "1.2.3"
edition = "2021"

[build-dependencies]
tauri-build = "2"
`,
  );
  writeText(
    root,
    CARGO_LOCKFILE,
    `# This file is automatically @generated by Cargo.
version = 4

[[package]]
name = "plexus"
version = "1.2.3"
dependencies = []
`,
  );
  writeJson(root, "package-lock.json", {
    name: "plexus-agent-config-monorepo",
    version: "1.2.3",
    lockfileVersion: 2,
    packages: {
      "": { name: "plexus-agent-config-monorepo", version: "1.2.3" },
      "apps/web": {
        name: "plexus-agent-config-web",
        version: "1.2.3",
        dependencies: { "plexus-agent-config-core": "1.2.3" },
      },
      "apps/desktop": {
        name: "plexus-agent-config-desktop",
        version: "1.2.3",
        devDependencies: { "@tauri-apps/cli": "^2.13.1" },
      },
      "packages/core": { name: "plexus-agent-config-core", version: "1.2.3" },
      "packages/cli": {
        name: "plexus-agent-config",
        version: "1.2.3",
        devDependencies: {
          "plexus-agent-config-core": "1.2.3",
          "plexus-agent-config-web": "1.2.3",
        },
      },
    },
    dependencies: {
      "plexus-agent-config-web": {
        version: "file:apps/web",
        requires: { "plexus-agent-config-core": "1.2.3" },
      },
      "plexus-agent-config-desktop": {
        version: "file:apps/desktop",
        requires: {},
      },
      "plexus-agent-config": {
        version: "file:packages/cli",
        requires: {
          "plexus-agent-config-core": "1.2.3",
          "plexus-agent-config-web": "1.2.3",
        },
      },
      "plexus-agent-config-core": {
        version: "file:packages/core",
        requires: { yaml: "^2.4.2" },
      },
    },
  });
  return root;
}

describe("bumpVersions", () => {
  it("bumps the desktop manifest and every internal pin and lockfile entry", () => {
    const root = createBumpFixture();
    const logs = [];
    const result = bumpVersions({ root, log: (line) => logs.push(line) });

    expect(result).toMatchObject({ current: "1.2.3", next: "1.2.4", dry: false });
    for (const manifest of VERSIONED_MANIFESTS) {
      expect(readManifest(root, manifest).version).toBe("1.2.4");
    }
    expect(readManifest(root, "apps/web/package.json").dependencies).toEqual({
      "plexus-agent-config-core": "1.2.4",
    });
    expect(readManifest(root, "packages/cli/package.json").devDependencies).toEqual({
      "plexus-agent-config-core": "1.2.4",
      "plexus-agent-config-web": "1.2.4",
    });
    expect(readCargoPackageVersion(root)).toBe("1.2.4");
    expect(readFileSync(join(root, CARGO_MANIFEST), "utf8")).toContain('version = "1.2.4"');
    expect(readFileSync(join(root, CARGO_LOCKFILE), "utf8")).toContain('version = "1.2.4"');

    const lock = readManifest(root, LOCKFILE);
    expect(lock.version).toBe("1.2.4");
    expect(lock.packages[""].version).toBe("1.2.4");
    expect(lock.packages["apps/desktop"].version).toBe("1.2.4");
    expect(lock.packages["apps/desktop"].devDependencies["@tauri-apps/cli"]).toBe("^2.13.1");
    expect(lock.packages["apps/web"].dependencies["plexus-agent-config-core"]).toBe("1.2.4");
    expect(lock.packages["packages/cli"].devDependencies).toEqual({
      "plexus-agent-config-core": "1.2.4",
      "plexus-agent-config-web": "1.2.4",
    });
    expect(lock.dependencies["plexus-agent-config-desktop"].requires).toEqual({});
    expect(lock.dependencies["plexus-agent-config-web"].requires["plexus-agent-config-core"]).toBe(
      "1.2.4",
    );
    expect(lock.dependencies["plexus-agent-config"].requires).toEqual({
      "plexus-agent-config-core": "1.2.4",
      "plexus-agent-config-web": "1.2.4",
    });
    expect(logs.join("\n")).toContain("1.2.3 → 1.2.4");
  });

  it("dry-run reports the desktop manifest and leaves files untouched", () => {
    const root = createBumpFixture();
    const before = readFileSync(join(root, "apps/desktop/package.json"), "utf8");
    const lockBefore = readFileSync(join(root, LOCKFILE), "utf8");
    const logs = [];

    const result = bumpVersions({ root, dry: true, log: (line) => logs.push(line) });

    expect(result).toMatchObject({ current: "1.2.3", next: "1.2.4", dry: true });
    expect(logs.join("\n")).toContain("apps/desktop/package.json");
    expect(logs.join("\n")).toContain(
      'apps/web/package.json: dependencies["plexus-agent-config-core"]',
    );
    expect(readFileSync(join(root, "apps/desktop/package.json"), "utf8")).toBe(before);
    expect(readFileSync(join(root, LOCKFILE), "utf8")).toBe(lockBefore);
  });

  it("accepts an explicit version", () => {
    const root = createBumpFixture();
    const result = bumpVersions({ root, explicit: "2.0.0", log: () => {} });
    expect(result.next).toBe("2.0.0");
    expect(readManifest(root, "apps/desktop/package.json").version).toBe("2.0.0");
    expect(readManifest(root, LOCKFILE).packages["apps/desktop"].version).toBe("2.0.0");
  });

  it("refuses to bump when the desktop manifest drifted from the root version", () => {
    const root = createBumpFixture();
    const desktop = readManifest(root, "apps/desktop/package.json");
    desktop.version = "1.2.2";
    writeJson(root, "apps/desktop/package.json", desktop);

    expect(() => bumpVersions({ root, log: () => {} })).toThrow(
      /version drift: apps\/desktop\/package\.json is 1\.2\.2/,
    );
  });

  it("refuses to bump when an internal pin drifted from the root version", () => {
    const root = createBumpFixture();
    const web = readManifest(root, "apps/web/package.json");
    web.dependencies["plexus-agent-config-core"] = "1.2.2";
    writeJson(root, "apps/web/package.json", web);

    expect(() => bumpVersions({ root, log: () => {} })).toThrow(
      /internal pin drift[\s\S]*apps\/web\/package\.json[\s\S]*plexus-agent-config-core/,
    );
  });

  it("refuses to bump when an internal pin is missing", () => {
    const root = createBumpFixture();
    const cli = readManifest(root, "packages/cli/package.json");
    Reflect.deleteProperty(cli.devDependencies, "plexus-agent-config-web");
    writeJson(root, "packages/cli/package.json", cli);

    expect(findInternalPinMismatches(root, "1.2.3")).toContainEqual(
      expect.objectContaining({
        manifest: "packages/cli/package.json",
        dependency: "plexus-agent-config-web",
        actual: null,
      }),
    );
    expect(() => bumpVersions({ root, log: () => {} })).toThrow(/internal pin drift/);
  });
});
