/**
 * scripts/version-files.mjs — single source of truth for monorepo version sync.
 *
 * Every workspace manifest shares the root `package.json` version, and the
 * internal packages are pinned to that exact version. `bump.mjs`,
 * `release-commit.mjs`, and `release-npm.mjs` all read these lists so a new
 * workspace (such as `apps/desktop`) cannot silently fall out of version sync.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const ROOT_MANIFEST = "package.json";
export const LOCKFILE = "package-lock.json";

/** Workspace manifests that must share the root version (root excluded). */
export const WORKSPACE_MANIFESTS = [
  "apps/web/package.json",
  "apps/desktop/package.json",
  "packages/core/package.json",
  "packages/cli/package.json",
];

/** Root + workspace manifests that carry the shared version. */
export const VERSIONED_MANIFESTS = [ROOT_MANIFEST, ...WORKSPACE_MANIFESTS];

/** Rust shell manifest/lockfile whose package version must match the release. */
export const CARGO_MANIFEST = "apps/desktop/src-tauri/Cargo.toml";
export const CARGO_LOCKFILE = "apps/desktop/src-tauri/Cargo.lock";
export const CARGO_PACKAGE_NAME = "plexus";

/** Files updated by `scripts/bump.mjs` and committed by `release-commit.mjs`. */
export const RELEASE_FILES = [
  ROOT_MANIFEST,
  LOCKFILE,
  ...WORKSPACE_MANIFESTS,
  CARGO_MANIFEST,
  CARGO_LOCKFILE,
];

/**
 * Internal workspace dependencies pinned to the exact monorepo version.
 * `field` is the manifest dependency block that must contain the pin.
 */
export const INTERNAL_PINS = [
  {
    manifest: "apps/web/package.json",
    field: "dependencies",
    dependency: "plexus-agent-config-core",
  },
  {
    manifest: "packages/cli/package.json",
    field: "devDependencies",
    dependency: "plexus-agent-config-core",
  },
  {
    manifest: "packages/cli/package.json",
    field: "devDependencies",
    dependency: "plexus-agent-config-web",
  },
];

export function readManifest(rootDir, manifestPath) {
  return JSON.parse(readFileSync(resolve(rootDir, manifestPath), "utf8"));
}

/**
 * Read the `[package] version` from the Tauri Rust manifest, or null when the
 * manifest is absent (older tags predating the Tauri migration).
 */
export function readCargoPackageVersion(rootDir, manifestPath = CARGO_MANIFEST) {
  const file = resolve(rootDir, manifestPath);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const match = /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(text);
  return match ? match[1] : null;
}

/** Versions for every versioned manifest, in `VERSIONED_MANIFESTS` order. */
export function readWorkspaceVersions(rootDir, manifests = VERSIONED_MANIFESTS) {
  return manifests.map((manifestPath) => [
    manifestPath,
    readManifest(rootDir, manifestPath).version,
  ]);
}

/** Workspace manifests whose version differs from the root version. */
export function findVersionDrift(rootDir) {
  const rootVersion = readManifest(rootDir, ROOT_MANIFEST).version;
  const drift = [];
  for (const manifestPath of WORKSPACE_MANIFESTS) {
    const actual = readManifest(rootDir, manifestPath).version;
    if (actual !== rootVersion) {
      drift.push({ manifest: manifestPath, actual, expected: rootVersion });
    }
  }
  // Tauri's Cargo package version is written into binary metadata and checked
  // by the desktop packaging script; keep it in lockstep with package.json.
  const cargoVersion = readCargoPackageVersion(rootDir);
  if (cargoVersion !== null && cargoVersion !== rootVersion) {
    drift.push({ manifest: CARGO_MANIFEST, actual: cargoVersion, expected: rootVersion });
  }
  return { rootVersion, drift };
}

/**
 * Internal exact-version pins that do not match `expectedVersion`.
 *
 * `skipMissingManifests` lets tooling verify older tags that predate a
 * workspace (for example `apps/desktop`, added in issue #18) without failing
 * on the absent manifest.
 */
export function findInternalPinMismatches(rootDir, expectedVersion, options = {}) {
  const mismatches = [];
  for (const pin of INTERNAL_PINS) {
    if (options.skipMissingManifests && !existsSync(resolve(rootDir, pin.manifest))) continue;
    const manifest = readManifest(rootDir, pin.manifest);
    const actual = manifest[pin.field]?.[pin.dependency];
    if (actual !== expectedVersion) {
      mismatches.push({
        manifest: pin.manifest,
        field: pin.field,
        dependency: pin.dependency,
        actual: actual ?? null,
        expected: expectedVersion,
      });
    }
  }
  return mismatches;
}
