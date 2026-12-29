/**
 * Tauri bundle output layout and release artifact naming.
 *
 * Tauri's bundler writes platform-specific files under
 * `src-tauri/target/<triple>/release/bundle/{dmg,macos,nsis,appimage,deb}`.
 * The release pipeline expects stable `Plexus-<version>-<platform>-<arch>...`
 * asset names (see `scripts/release-assets.mjs`), so packaging renames (and for
 * macOS zips the `.app` with `ditto`) into `apps/desktop/release/`.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { formatBytes, summarizeDirectory } from "./fs-utils.js";
import {
  type DesktopArch,
  type DesktopPlatform,
  type DesktopTarget,
  resolveDesktopTarget,
} from "./targets.js";

export const DEFAULT_PRODUCT_NAME = "Plexus";
export const DEFAULT_BINARY_NAME = "plexus";
/** Release output directory, relative to `apps/desktop`. */
export const DEFAULT_RELEASE_DIR = "release";

export class TauriArtifactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TauriArtifactError";
  }
}

export type ArtifactKind = "dmg" | "mac-zip" | "nsis" | "appimage" | "deb" | "app-dir" | "binary";

export interface ReleaseArtifactPlanItem {
  kind: ArtifactKind;
  /** Path relative to `src-tauri/target/<triple>/release`. */
  source: string;
  /** Final file (or unpacked directory) name inside `apps/desktop/release`. */
  name: string;
}

export interface ReleaseArtifactPlanOptions {
  version: string;
  platform: DesktopPlatform;
  arch: DesktopArch;
  productName?: string;
  binaryName?: string;
  /** Build only an unpacked app/binary for local smoke tests. */
  unpacked?: boolean;
}

/**
 * Plan which Tauri outputs become which release artifacts for a target.
 *
 * The names follow Tauri 2's bundler (`tauri-bundler` 2.13.x):
 *   - macOS: `bundle/macos/<product>.app`, `bundle/dmg/<product>_<version>_<aarch64|x64>.dmg`
 *   - Windows: `bundle/nsis/<product>_<version>_x64-setup.exe`
 *   - Linux: `bundle/appimage/<product>_<version>_amd64.AppImage`,
 *            `bundle/deb/<product>_<version>_amd64.deb`
 * Release names always use the `Plexus-<version>-...` prefix required by
 * `scripts/release-assets.mjs`, independent of the bundle product name.
 */
export function planReleaseArtifacts(
  options: ReleaseArtifactPlanOptions,
): ReleaseArtifactPlanItem[] {
  const { version, platform, arch } = options;
  resolveDesktopTarget(platform, arch);
  const product = options.productName?.trim() || DEFAULT_PRODUCT_NAME;
  const binary = options.binaryName?.trim() || DEFAULT_BINARY_NAME;
  const unpacked = options.unpacked === true;

  if (platform === "mac") {
    const appSource = `bundle/macos/${product}.app`;
    if (unpacked) {
      return [{ kind: "app-dir", source: appSource, name: `${product}.app` }];
    }
    const tauriArch = arch === "arm64" ? "aarch64" : "x64";
    return [
      {
        kind: "dmg",
        source: `bundle/dmg/${product}_${version}_${tauriArch}.dmg`,
        name: `Plexus-${version}-mac-${arch}.dmg`,
      },
      {
        kind: "mac-zip",
        source: appSource,
        name: `Plexus-${version}-mac-${arch}.zip`,
      },
    ];
  }

  if (platform === "win") {
    if (unpacked) {
      return [{ kind: "binary", source: `${binary}.exe`, name: `${binary}.exe` }];
    }
    return [
      {
        kind: "nsis",
        source: `bundle/nsis/${product}_${version}_x64-setup.exe`,
        name: `Plexus-${version}-win-x64-setup.exe`,
      },
    ];
  }

  // linux
  if (unpacked) {
    return [{ kind: "binary", source: binary, name: binary }];
  }
  return [
    {
      kind: "appimage",
      source: `bundle/appimage/${product}_${version}_amd64.AppImage`,
      name: `Plexus-${version}-linux-x86_64.AppImage`,
    },
    {
      kind: "deb",
      source: `bundle/deb/${product}_${version}_amd64.deb`,
      name: `Plexus-${version}-linux-amd64.deb`,
    },
  ];
}

/**
 * Expected release asset names for a normal (non-`--dir`) build of a target.
 * macOS builds also produce a stable-name Sparkle appcast after packaging.
 */
export function expectedReleaseArtifactNames(
  version: string,
  platform: DesktopPlatform,
  arch: DesktopArch,
): string[] {
  const names = planReleaseArtifacts({ version, platform, arch }).map((item) => item.name);
  if (platform === "mac") names.push(`appcast-${arch}.xml`);
  return names;
}

interface FallbackRule {
  relativeDir: string;
  match: (name: string, isDirectory: boolean, version: string) => boolean;
}

const FALLBACK_RULES: Partial<Record<ArtifactKind, FallbackRule>> = {
  dmg: {
    relativeDir: "bundle/dmg",
    match: (name, isDirectory, version) =>
      !isDirectory && name.endsWith(".dmg") && name.includes(version),
  },
  "mac-zip": {
    relativeDir: "bundle/macos",
    match: (name, isDirectory) => isDirectory && name.endsWith(".app"),
  },
  "app-dir": {
    relativeDir: "bundle/macos",
    match: (name, isDirectory) => isDirectory && name.endsWith(".app"),
  },
  nsis: {
    relativeDir: "bundle/nsis",
    match: (name, isDirectory, version) =>
      !isDirectory && name.endsWith("-setup.exe") && name.includes(version),
  },
  appimage: {
    relativeDir: "bundle/appimage",
    match: (name, isDirectory, version) =>
      !isDirectory && name.endsWith(".AppImage") && name.includes(version),
  },
  deb: {
    relativeDir: "bundle/deb",
    match: (name, isDirectory, version) =>
      !isDirectory && name.endsWith(".deb") && name.includes(version),
  },
};

/** Lowercase product/bundle name with punctuation collapsed for prefix matching. */
function productKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function safeListDirectory(dir: string): Array<{ name: string; isDirectory: boolean }> {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.name !== ".DS_Store")
      .map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export interface ResolvedArtifactSource {
  path: string;
  usedFallback: boolean;
}

/**
 * Locate the Tauri output for a plan item. The expected path is authoritative;
 * if Tauri's naming differs slightly (for example a lowercased product name on
 * Linux), fall back to the single matching file for this version in the same
 * bundle directory so packaging stays robust without silently accepting stale
 * artifacts from older versions.
 */
export function findTauriArtifactSource(options: {
  targetReleaseDir: string;
  item: ReleaseArtifactPlanItem;
  version: string;
  productName?: string;
}): ResolvedArtifactSource | null {
  const targetReleaseDir = path.resolve(options.targetReleaseDir);
  const expectedPath = path.join(targetReleaseDir, ...options.item.source.split("/"));
  if (existsSync(expectedPath)) {
    return { path: expectedPath, usedFallback: false };
  }

  const rule = FALLBACK_RULES[options.item.kind];
  if (!rule) return null;
  const fallbackDir = path.join(targetReleaseDir, ...rule.relativeDir.split("/"));
  let candidates = safeListDirectory(fallbackDir).filter((entry) =>
    rule.match(entry.name, entry.isDirectory, options.version),
  );
  const product = options.productName?.trim();
  if (product && candidates.length > 1) {
    const key = productKey(product);
    const preferred = candidates.filter((entry) => {
      const candidate = productKey(entry.name);
      return candidate === key || candidate.startsWith(`${key}-`);
    });
    if (preferred.length > 0) candidates = preferred;
  }
  if (candidates.length !== 1) return null;
  return { path: path.join(fallbackDir, candidates[0].name), usedFallback: true };
}

/** Zip a macOS `.app` bundle with `ditto` so extended attributes/metadata survive. */
export function zipMacAppWithDitto(appPath: string, zipPath: string): void {
  rmSync(zipPath, { force: true });
  const result = spawnSync(
    "ditto",
    ["-c", "-k", "--sequesterRsrc", "--keepParent", appPath, zipPath],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.error) {
    throw new TauriArtifactError(
      `Could not zip ${appPath} with ditto: ${result.error.message}. "ditto" is available on macOS; build macOS artifacts on a macOS host.`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new TauriArtifactError(
      `ditto failed while zipping ${path.basename(appPath)}${detail ? `: ${detail}` : ""}.`,
    );
  }
}

export type ZipApp = (appPath: string, zipPath: string) => void;

export interface CollectReleaseArtifactsOptions {
  target: DesktopTarget;
  version: string;
  /** `src-tauri/target/<triple>/release` produced by `tauri build --target`. */
  targetReleaseDir: string;
  /** Usually `<appDir>/release`; cleared before copying. */
  releaseDir: string;
  productName?: string;
  binaryName?: string;
  unpacked?: boolean;
  log?: (message: string) => void;
  /** Test seam: replace the macOS `ditto` zip step. */
  zipApp?: ZipApp;
}

export interface CollectedArtifact {
  name: string;
  /** Absolute path inside the release directory. */
  path: string;
  bytes: number;
  kind: ArtifactKind;
  directory: boolean;
}

function artifactSourceError(
  options: CollectReleaseArtifactsOptions,
  item: ReleaseArtifactPlanItem,
  targetReleaseDir: string,
): TauriArtifactError {
  const rule = FALLBACK_RULES[item.kind];
  const expectedPath = path.join(targetReleaseDir, ...item.source.split("/"));
  const lines = [
    `Tauri build did not produce the expected ${item.kind} artifact for ${options.target.platform}/${options.target.arch}:`,
    `  expected: ${expectedPath}`,
  ];
  if (rule) {
    const fallbackDir = path.join(targetReleaseDir, ...rule.relativeDir.split("/"));
    const entries = safeListDirectory(fallbackDir);
    lines.push(
      `  directory ${fallbackDir}: ${entries.length > 0 ? entries.map((entry) => entry.name).join(", ") : "(missing or empty)"}`,
    );
  }
  lines.push(
    "Check the Tauri build output above and the bundle configuration in src-tauri/tauri.conf.json.",
  );
  return new TauriArtifactError(lines.join("\n"));
}

function verifyNonEmptyFile(filePath: string, label: string): number {
  let size = 0;
  try {
    if (!statSync(filePath).isFile()) {
      throw new TauriArtifactError(`${label} is not a regular file: ${filePath}`);
    }
    size = statSync(filePath).size;
  } catch (error) {
    if (error instanceof TauriArtifactError) throw error;
    throw new TauriArtifactError(`${label} is missing after packaging: ${filePath}`);
  }
  if (size === 0) throw new TauriArtifactError(`${label} is empty: ${filePath}`);
  return size;
}

/**
 * Copy/rename the Tauri bundle outputs into the release directory, clearing
 * any previous artifacts first. Returns the produced artifacts with sizes.
 */
export function collectReleaseArtifacts(
  options: CollectReleaseArtifactsOptions,
): CollectedArtifact[] {
  const targetReleaseDir = path.resolve(options.targetReleaseDir);
  const releaseDir = path.resolve(options.releaseDir);
  const log = options.log ?? (() => undefined);
  const zipApp = options.zipApp ?? zipMacAppWithDitto;

  if (!existsSync(targetReleaseDir)) {
    throw new TauriArtifactError(
      `Tauri build output directory is missing: ${targetReleaseDir}. Run the Tauri build for ${options.target.triple} before collecting artifacts.`,
    );
  }

  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(releaseDir, { recursive: true });

  const plan = planReleaseArtifacts({
    version: options.version,
    platform: options.target.platform,
    arch: options.target.arch,
    productName: options.productName,
    binaryName: options.binaryName,
    unpacked: options.unpacked,
  });

  const artifacts: CollectedArtifact[] = [];
  for (const item of plan) {
    const resolved = findTauriArtifactSource({
      targetReleaseDir,
      item,
      version: options.version,
      productName: options.productName,
    });
    if (!resolved) throw artifactSourceError(options, item, targetReleaseDir);
    if (resolved.usedFallback) {
      log(`using Tauri output ${path.relative(targetReleaseDir, resolved.path)} for ${item.name}`);
    }

    const destination = path.join(releaseDir, item.name);
    mkdirSync(path.dirname(destination), { recursive: true });

    if (item.kind === "mac-zip") {
      zipApp(resolved.path, destination);
      const bytes = verifyNonEmptyFile(destination, `macOS zip ${item.name}`);
      artifacts.push({
        name: item.name,
        path: destination,
        bytes,
        kind: item.kind,
        directory: false,
      });
      continue;
    }

    if (item.kind === "app-dir") {
      // Preserve symlinks inside an unpacked app bundle (frameworks/frameworks
      // links); the bundle is already self-contained.
      cpSync(resolved.path, destination, { recursive: true });
      const summary = summarizeDirectory(destination);
      if (summary.files === 0) {
        throw new TauriArtifactError(`Unpacked app is empty after copying: ${destination}`);
      }
      artifacts.push({
        name: item.name,
        path: destination,
        bytes: summary.bytes,
        kind: item.kind,
        directory: true,
      });
      continue;
    }

    if (item.kind === "binary") {
      copyFileSync(resolved.path, destination);
      if (options.target.platform !== "win") {
        chmodSync(destination, 0o755);
      }
      const bytes = verifyNonEmptyFile(destination, `binary ${item.name}`);
      artifacts.push({
        name: item.name,
        path: destination,
        bytes,
        kind: item.kind,
        directory: false,
      });
      continue;
    }

    // Installers and archives: copy under the stable release name.
    copyFileSync(resolved.path, destination);
    const bytes = verifyNonEmptyFile(destination, `artifact ${item.name}`);
    artifacts.push({
      name: item.name,
      path: destination,
      bytes,
      kind: item.kind,
      directory: false,
    });
  }

  return artifacts;
}

/** Render a collected artifact for build logs. */
export function describeCollectedArtifact(artifact: CollectedArtifact): string {
  const size = artifact.directory
    ? `dir, ${formatBytes(artifact.bytes)}`
    : formatBytes(artifact.bytes);
  return `${artifact.name} (${size})`;
}
