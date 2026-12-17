#!/usr/bin/env node
/**
 * scripts/bump.mjs — synchronized version bump for the Plexus monorepo.
 *
 * Every manifest listed in `scripts/version-files.mjs` carries the same
 * version and every internal workspace dependency stays pinned to it.
 *
 * Usage:
 *   node scripts/bump.mjs              # auto-increment patch (0.0.19 → 0.0.20)
 *   node scripts/bump.mjs 0.1.0        # explicit version
 *   node scripts/bump.mjs --dry        # print plan, don't write
 *
 * Updates the version field in:
 *   - package.json
 *   - apps/web/package.json
 *   - apps/desktop/package.json
 *   - packages/core/package.json
 *   - packages/cli/package.json
 *   - package-lock.json
 *   - apps/desktop/src-tauri/Cargo.toml
 *   - apps/desktop/src-tauri/Cargo.lock
 * And keeps the internal workspace pins on the new version.
 *
 * Exits non-zero on any inconsistency or write failure.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CARGO_LOCKFILE,
  CARGO_MANIFEST,
  CARGO_PACKAGE_NAME,
  INTERNAL_PINS,
  LOCKFILE,
  ROOT_MANIFEST,
  VERSIONED_MANIFESTS,
  WORKSPACE_MANIFESTS,
  findInternalPinMismatches,
  findVersionDrift,
  readManifest,
} from "./version-files.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readPkgText(root, rel) {
  return readFileSync(resolve(root, rel), "utf8");
}

function writePkgText(root, rel, text) {
  writeFileSync(resolve(root, rel), text, "utf8");
}

function writeJson(root, rel, value) {
  writeFileSync(resolve(root, rel), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * Replace the top-level `"version": "X.Y.Z"` line in a package.json without
 * reformatting the rest of the file (so biome's preferred line wrapping for
 * arrays/objects is preserved).
 */
function replaceVersionField(text, next) {
  const re = /"version"\s*:\s*"\d+\.\d+\.\d+"/;
  if (!re.test(text)) throw new Error("could not find a top-level version field");
  return text.replace(re, `"version": "${next}"`);
}

/**
 * Replace an internal `"<package>": "X.Y.Z"` exact pin. Workspace pins are
 * always exact semver, so the match is unambiguous.
 */
function replacePinnedDependency(text, dependency, next) {
  const escaped = dependency.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`"${escaped}"\\s*:\\s*"\\d+\\.\\d+\\.\\d+"`);
  if (!re.test(text)) return text;
  return text.replace(re, `"${dependency}": "${next}"`);
}

/**
 * Replace the `[package] version` in the Tauri Cargo manifest. The desktop
 * packaging script rejects a Cargo version that differs from package.json.
 */
function replaceCargoPackageVersion(text, next) {
  const re = /^(\[package\][\s\S]*?^version\s*=\s*)"\d+\.\d+\.\d+"/m;
  if (!re.test(text)) throw new Error(`could not find [package] version in ${CARGO_MANIFEST}`);
  return text.replace(re, `$1"${next}"`);
}

/**
 * Replace the desktop crate's version in Cargo.lock. Cargo writes the package
 * version into [[package]] blocks; only the Tauri shell crate is ours.
 */
function replaceCargoLockVersion(text, next) {
  const escaped = CARGO_PACKAGE_NAME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(\\[\\[package\\]\\]\\s*\\r?\\nname = "${escaped}"\\s*\\r?\\nversion = )"\\d+\\.\\d+\\.\\d+"`,
  );
  if (!re.test(text)) {
    throw new Error(
      `could not find [[package]] ${CARGO_PACKAGE_NAME} version in ${CARGO_LOCKFILE}`,
    );
  }
  return text.replace(re, `$1"${next}"`);
}

function bumpCargoFiles(root, next) {
  const cargoManifest = resolve(root, CARGO_MANIFEST);
  if (!existsSync(cargoManifest)) return;
  writePkgText(
    root,
    CARGO_MANIFEST,
    replaceCargoPackageVersion(readPkgText(root, CARGO_MANIFEST), next),
  );

  const cargoLock = resolve(root, CARGO_LOCKFILE);
  if (existsSync(cargoLock)) {
    writePkgText(
      root,
      CARGO_LOCKFILE,
      replaceCargoLockVersion(readPkgText(root, CARGO_LOCKFILE), next),
    );
  }
}

function replaceIfCurrent(holder, key, current, next) {
  if (holder?.[key] === current) {
    holder[key] = next;
  }
}

function manifestToLockPackagePath(path) {
  return path.replace(/\/package\.json$/, "");
}

function pinsForManifest(manifest) {
  return INTERNAL_PINS.filter((pin) => pin.manifest === manifest);
}

function bumpPackageLock(root, current, next, packageNames) {
  const lock = readManifest(root, LOCKFILE);

  replaceIfCurrent(lock, "version", current, next);
  replaceIfCurrent(lock.packages?.[""], "version", current, next);

  for (const manifest of WORKSPACE_MANIFESTS) {
    replaceIfCurrent(
      lock.packages?.[manifestToLockPackagePath(manifest)],
      "version",
      current,
      next,
    );
  }

  for (const pin of INTERNAL_PINS) {
    const lockPath = manifestToLockPackagePath(pin.manifest);
    replaceIfCurrent(lock.packages?.[lockPath]?.[pin.field], pin.dependency, current, next);

    // The lockfile also carries a legacy `dependencies` tree keyed by package
    // name, where workspace `requires` blocks hold the same exact pins.
    const packageName = packageNames.get(pin.manifest);
    if (packageName) {
      replaceIfCurrent(lock.dependencies?.[packageName]?.requires, pin.dependency, current, next);
    }
  }

  writeJson(root, LOCKFILE, lock);
}

export function bumpPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`Cannot patch-bump non-semver version: ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export function isValidSemver(version) {
  return /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * Bump every versioned manifest + internal pin + lockfile entry.
 *
 * Returns the resolved version plan so callers (and tests) can inspect it.
 * Throws on version/pin drift instead of silently producing a mixed release.
 */
export function bumpVersions(options = {}) {
  const root = options.root ?? ROOT;
  const dry = options.dry ?? false;
  const explicit = options.explicit;
  const log = options.log ?? ((line) => console.log(line));

  const rootPkg = readManifest(root, ROOT_MANIFEST);
  const current = rootPkg.version;
  if (!isValidSemver(current)) {
    throw new Error(`root package.json has non-semver version: ${current}`);
  }

  const next = explicit ?? bumpPatch(current);
  if (!isValidSemver(next)) {
    throw new Error(`target version is not valid semver: ${next}`);
  }

  // Sanity: every workspace and internal pin must currently match the root.
  const { drift } = findVersionDrift(root);
  if (drift.length > 0) {
    const first = drift[0];
    throw new Error(
      `version drift: ${first.manifest} is ${first.actual}, root is ${first.expected}. Fix manually first.`,
    );
  }
  const pinMismatches = findInternalPinMismatches(root, current);
  if (pinMismatches.length > 0) {
    const details = pinMismatches
      .map(
        (pin) =>
          `${pin.manifest} ${pin.field}["${pin.dependency}"] is ${pin.actual ?? "<missing>"}, expected ${current}`,
      )
      .join("; ");
    throw new Error(`internal pin drift: ${details}. Fix manually first.`);
  }

  const packageNames = new Map();
  for (const manifest of VERSIONED_MANIFESTS) {
    packageNames.set(manifest, readManifest(root, manifest).name);
  }

  log(`[bump] ${current} → ${next}${dry ? " (dry run)" : ""}`);

  if (dry) {
    for (const manifest of VERSIONED_MANIFESTS) {
      log(`  - ${manifest}: version → ${next}`);
    }
    for (const pin of INTERNAL_PINS) {
      log(`  - ${pin.manifest}: ${pin.field}["${pin.dependency}"] → ${next}`);
    }
    log(`  - ${LOCKFILE}: workspace versions + internal pins → ${next}`);
    if (existsSync(resolve(root, CARGO_MANIFEST))) {
      log(`  - ${CARGO_MANIFEST}: [package] version → ${next}`);
    }
    if (existsSync(resolve(root, CARGO_LOCKFILE))) {
      log(`  - ${CARGO_LOCKFILE}: [[package]] ${CARGO_PACKAGE_NAME} version → ${next}`);
    }
    return { current, next, dry: true };
  }

  for (const manifest of VERSIONED_MANIFESTS) {
    let text = readPkgText(root, manifest);
    text = replaceVersionField(text, next);
    for (const pin of pinsForManifest(manifest)) {
      text = replacePinnedDependency(text, pin.dependency, next);
    }
    writePkgText(root, manifest, text);
  }
  bumpPackageLock(root, current, next, packageNames);
  bumpCargoFiles(root, next);

  log("[bump] done. Don't forget to commit + tag.");
  return { current, next, dry: false };
}

function main() {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry");
  const explicit = args.find((arg) => !arg.startsWith("--"));
  try {
    bumpVersions({ dry, explicit });
  } catch (error) {
    console.error(`[bump] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
