/**
 * Bundled Node.js sidecar staging for the Tauri shell.
 *
 * The packaged desktop app must never depend on a system Node install. Tauri
 * declares `externalBin: ["binaries/node"]` and resolves the sidecar for the
 * build target as `binaries/node-<target-triple>` (plus `.exe` on Windows), so
 * this module downloads the pinned Node archive into
 * `apps/desktop/.cache/node/`, extracts just the Node binary, and writes it to
 * `apps/desktop/src-tauri/binaries/`.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { formatBytes } from "./fs-utils.js";
import { type DesktopTarget, resolveDesktopTarget } from "./targets.js";

/**
 * Pinned Node LTS version shipped as the desktop sidecar. Keep in sync with
 * `.nvmrc` (the tests pin that parity so a Node upgrade cannot leave the
 * packaged sidecar behind).
 */
export const NODE_VERSION = "20.19.6";
export const NODE_DOWNLOAD_BASE_URL = "https://nodejs.org/dist";
/** Download cache directory, relative to `apps/desktop`. */
export const DEFAULT_NODE_CACHE_DIR = ".cache/node";
/** Tauri sidecar directory, relative to `apps/desktop`. */
export const DEFAULT_NODE_BINARIES_DIR = "src-tauri/binaries";

export class NodeSidecarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NodeSidecarError";
  }
}

export interface NodeDistribution {
  version: string;
  /** Node's download platform token: `darwin`, `linux`, or `win`. */
  distPlatform: "darwin" | "linux" | "win";
  distArch: "arm64" | "x64";
  /** Archive file name, e.g. `node-v20.19.6-darwin-arm64.tar.gz`. */
  archiveName: string;
  archiveUrl: string;
  /** Top-level directory inside the archive. */
  archiveTopDir: string;
  /** Path of the Node binary relative to `archiveTopDir`. */
  binaryPathInArchive: string;
  executableName: "node" | "node.exe";
}

export function nodeSidecarFileName(target: DesktopTarget): string {
  return `node-${target.triple}${target.platform === "win" ? ".exe" : ""}`;
}

/** Resolve the Node distribution archive that matches a desktop target. */
export function resolveNodeDistribution(
  target: DesktopTarget,
  version: string = NODE_VERSION,
): NodeDistribution {
  // Validate the target even when callers construct one by hand.
  resolveDesktopTarget(target.platform, target.arch);

  const distPlatform =
    target.platform === "mac" ? "darwin" : target.platform === "win" ? "win" : "linux";
  const distArch = target.arch;
  const extension = distPlatform === "win" ? "zip" : "tar.gz";
  const archiveTopDir = `node-v${version}-${distPlatform}-${distArch}`;
  const archiveName = `${archiveTopDir}.${extension}`;
  return {
    version,
    distPlatform,
    distArch,
    archiveName,
    archiveUrl: `${NODE_DOWNLOAD_BASE_URL}/v${version}/${archiveName}`,
    archiveTopDir,
    binaryPathInArchive: distPlatform === "win" ? "node.exe" : "bin/node",
    executableName: distPlatform === "win" ? "node.exe" : "node",
  };
}

export interface DownloadNodeArchiveOptions {
  url: string;
  destination: string;
  log?: (message: string) => void;
}

export type DownloadNodeArchive = (options: DownloadNodeArchiveOptions) => Promise<void>;

/**
 * Download a Node archive from nodejs.org. The caller writes to a temporary
 * path and renames it into the cache, so a failed download never leaves a
 * half-written archive behind.
 */
export async function downloadNodeArchive(options: DownloadNodeArchiveOptions): Promise<void> {
  options.log?.(`downloading ${options.url}`);
  let response: Response;
  try {
    response = await fetch(options.url, { redirect: "follow" });
  } catch (error) {
    throw new NodeSidecarError(
      `Could not download Node from ${options.url}: ${errorMessage(error)}. Check network access, or pre-seed the archive into the Node cache directory.`,
    );
  }
  if (!response.ok) {
    throw new NodeSidecarError(
      `Could not download Node from ${options.url}: HTTP ${response.status} ${response.statusText}.`,
    );
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length === 0) {
    throw new NodeSidecarError(`Downloaded an empty Node archive from ${options.url}.`);
  }
  await writeFile(options.destination, data);
}

export interface ExtractNodeArchiveOptions {
  archivePath: string;
  target: DesktopTarget;
  distribution: NodeDistribution;
  /** Empty temporary directory where the archive is extracted. */
  destinationDir: string;
}

export type ExtractNodeArchive = (options: ExtractNodeArchiveOptions) => void;

/**
 * Extract a Node archive with the system `tar` (bsdtar on macOS/Windows, GNU
 * tar on Linux). The whole archive is extracted into a temporary directory and
 * only the Node binary is copied out, so no npm/corepack files pollute the
 * staged runtime.
 */
export function extractNodeArchive(options: ExtractNodeArchiveOptions): void {
  const { archivePath, distribution, destinationDir } = options;
  mkdirSync(destinationDir, { recursive: true });
  const isZip = distribution.archiveName.endsWith(".zip");
  const args = isZip
    ? ["-xf", archivePath, "-C", destinationDir]
    : ["-xzf", archivePath, "-C", destinationDir];
  const result = spawnSync("tar", args, { encoding: "utf8", windowsHide: true });
  if (result.error) {
    throw new NodeSidecarError(
      `Could not extract ${distribution.archiveName}: ${result.error.message}. A working "tar" is required (bsdtar ships with macOS and Windows 10+).`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new NodeSidecarError(
      `Could not extract ${distribution.archiveName}${detail ? `: ${detail}` : ""}. Delete the cached archive and retry.`,
    );
  }
  const extractedBinary = path.join(
    destinationDir,
    distribution.archiveTopDir,
    ...distribution.binaryPathInArchive.split("/"),
  );
  if (!existsSync(extractedBinary)) {
    throw new NodeSidecarError(
      `Node archive ${distribution.archiveName} does not contain ${distribution.archiveTopDir}/${distribution.binaryPathInArchive}.`,
    );
  }
}

export interface EnsureNodeSidecarOptions {
  /** `apps/desktop` workspace directory. */
  appDir: string;
  target: DesktopTarget;
  /** Node version to stage; defaults to the pinned `NODE_VERSION`. */
  version?: string;
  /** Download cache directory (absolute, or relative to `appDir`). */
  cacheDir?: string;
  /** Sidecar output directory (absolute, or relative to `appDir`). */
  binariesDir?: string;
  log?: (message: string) => void;
  /** Test seam: replace the network download. */
  download?: DownloadNodeArchive;
  /** Test seam: replace the archive extraction. */
  extract?: ExtractNodeArchive;
}

export interface NodeSidecarResult {
  /** Absolute path of `node-<target-triple>` (`.exe` on Windows). */
  binaryPath: string;
  archivePath: string;
  target: DesktopTarget;
  version: string;
  /** True when the archive was downloaded during this call rather than cached. */
  downloaded: boolean;
  bytes: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasArchiveMagic(archivePath: string, distribution: NodeDistribution): boolean {
  let fd: number | null = null;
  try {
    const header = Buffer.alloc(4);
    fd = openSync(archivePath, "r");
    const read = readSync(fd, header, 0, header.length, 0);
    if (read < 2) return false;
    if (distribution.archiveName.endsWith(".zip")) {
      return header[0] === 0x50 && header[1] === 0x4b;
    }
    // gzip magic number
    return header[0] === 0x1f && header[1] === 0x8b;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors on a read-only probe.
      }
    }
  }
}

function isUsableArchive(archivePath: string, distribution: NodeDistribution): boolean {
  try {
    if (statSync(archivePath).size === 0) return false;
  } catch {
    return false;
  }
  return hasArchiveMagic(archivePath, distribution);
}

/**
 * Ensure the pinned Node binary for `target` exists at
 * `src-tauri/binaries/node-<triple>` (`.exe` on Windows).
 *
 * The download archive is cached under `apps/desktop/.cache/node/`; a valid
 * cached archive is reused without network access. A corrupt/truncated cached
 * archive is replaced automatically.
 */
export async function ensureNodeSidecar(
  options: EnsureNodeSidecarOptions,
): Promise<NodeSidecarResult> {
  const appDir = path.resolve(options.appDir);
  const target = options.target;
  const version = options.version ?? NODE_VERSION;
  const distribution = resolveNodeDistribution(target, version);
  const cacheDir = path.resolve(appDir, options.cacheDir ?? DEFAULT_NODE_CACHE_DIR);
  const binariesDir = path.resolve(appDir, options.binariesDir ?? DEFAULT_NODE_BINARIES_DIR);
  const archivePath = path.join(cacheDir, distribution.archiveName);
  const binaryPath = path.join(binariesDir, nodeSidecarFileName(target));
  const log = options.log ?? (() => undefined);
  const download = options.download ?? downloadNodeArchive;
  const extract = options.extract ?? extractNodeArchive;

  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(binariesDir, { recursive: true });

  let downloaded = false;

  const fetchArchive = async (): Promise<void> => {
    const tempArchive = `${archivePath}.download-${process.pid}-${Date.now()}`;
    try {
      await download({ url: distribution.archiveUrl, destination: tempArchive, log });
      if (!existsSync(tempArchive)) {
        throw new NodeSidecarError(
          `Node download did not produce ${path.basename(tempArchive)} for ${distribution.archiveUrl}.`,
        );
      }
      if (!isUsableArchive(tempArchive, distribution)) {
        throw new NodeSidecarError(
          `Downloaded file from ${distribution.archiveUrl} is not a valid ${distribution.archiveName.endsWith(".zip") ? "zip" : "gzip"} archive.`,
        );
      }
      rmSync(archivePath, { force: true });
      renameSync(tempArchive, archivePath);
      downloaded = true;
      log(`cached ${distribution.archiveName} in ${path.relative(appDir, cacheDir) || "."}`);
    } catch (error) {
      rmSync(tempArchive, { force: true });
      if (error instanceof NodeSidecarError) throw error;
      throw new NodeSidecarError(
        `Could not download Node ${version} (${distribution.archiveUrl}): ${errorMessage(error)}.`,
      );
    }
  };

  if (isUsableArchive(archivePath, distribution)) {
    log(`using cached ${distribution.archiveName}`);
  } else {
    if (existsSync(archivePath)) {
      log(`discarding invalid cached Node archive ${distribution.archiveName}`);
      rmSync(archivePath, { force: true });
    }
    await fetchArchive();
  }

  const extractToSidecar = (): void => {
    const tempDir = mkdtempSync(path.join(binariesDir, ".node-extract-"));
    const tempSidecar = `${binaryPath}.tmp-${process.pid}`;
    try {
      extract({ archivePath, target, distribution, destinationDir: tempDir });
      const extractedBinary = path.join(
        tempDir,
        distribution.archiveTopDir,
        ...distribution.binaryPathInArchive.split("/"),
      );
      if (!existsSync(extractedBinary)) {
        throw new NodeSidecarError(
          `Extracting ${distribution.archiveName} did not produce ${distribution.archiveTopDir}/${distribution.binaryPathInArchive}.`,
        );
      }
      const extractedBytes = statSync(extractedBinary).size;
      if (extractedBytes === 0) {
        throw new NodeSidecarError(
          `Extracted Node binary from ${distribution.archiveName} is empty.`,
        );
      }
      copyFileSync(extractedBinary, tempSidecar);
      if (target.platform !== "win") {
        chmodSync(tempSidecar, 0o755);
      }
      rmSync(binaryPath, { force: true });
      renameSync(tempSidecar, binaryPath);
    } catch (error) {
      rmSync(tempSidecar, { force: true });
      if (error instanceof NodeSidecarError) throw error;
      throw new NodeSidecarError(
        `Could not stage the Node ${version} sidecar for ${target.triple}: ${errorMessage(error)}. Delete ${path.relative(appDir, archivePath)} and retry.`,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  };

  extractToSidecar();

  const bytes = statSync(binaryPath).size;
  log(
    `staged Node ${version} sidecar at ${path.relative(appDir, binaryPath)} (${formatBytes(bytes)})`,
  );
  return {
    binaryPath,
    archivePath,
    target,
    version,
    downloaded,
    bytes,
  };
}
