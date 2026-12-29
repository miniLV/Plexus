/**
 * Sparkle 2 auto-update staging for the macOS desktop build.
 *
 * Sparkle is a universal macOS framework with its own signing tools. This
 * module downloads a pinned, checksum-verified Sparkle release into the desktop
 * cache, stages `Sparkle.framework` for Tauri (which bundles and signs it), and
 * renders the small Info.plist that tells the app where its update feed lives.
 *
 * Release feeds are architecture-specific: Sparkle's stock `generate_appcast`
 * refuses two archives with the same bundle version, and the arm64/x64 desktop
 * artifacts are thin builds. Embedding the matching feed URL into each build
 * keeps an Intel app from downloading an Apple-silicon update.
 */
import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { DesktopArch } from "./targets.js";

/** Pinned Sparkle release. The framework and CLI tools must stay in lockstep. */
export const SPARKLE_VERSION = "2.11.1";
/** Sparkle release archive, verified by [SPARKLE_ARCHIVE_SHA256] before extraction. */
export const SPARKLE_ARCHIVE_SHA256 =
  "d1ab0b72bb04127d1bc3c530a65521a69399149c772d18937e4b5a18a73ade98";
/** Cache directory, relative to `apps/desktop`. */
export const DEFAULT_SPARKLE_CACHE_DIR = ".cache/sparkle";
/** Tauri discovers this file automatically and merges it into the bundle plist. */
export const SPARKLE_INFO_PLIST_PATH = "src-tauri/Info.plist";
/** Staged framework directory, relative to `apps/desktop` (Tauri-config relative name). */
export const SPARKLE_FRAMEWORK_DIR = "src-tauri/Sparkle.framework";
/** Feed host for GitHub Release assets. Override with SPARKLE_FEED_BASE_URL. */
export const DEFAULT_SPARKLE_FEED_BASE_URL =
  "https://github.com/miniLV/Plexus/releases/latest/download";

export const SPARKLE_PRIVATE_KEY_ENV = "SPARKLE_PRIVATE_KEY";
export const SPARKLE_PUBLIC_KEY_ENV = "SPARKLE_PUBLIC_ED_KEY";
export const SPARKLE_FEED_BASE_URL_ENV = "SPARKLE_FEED_BASE_URL";

const ED25519_SEED_BYTES = 32;
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPARKLE_KEY_BASE64_RE = /^[A-Za-z0-9+/]{43}=$/;
const SPARKLE_VERSION_RE = /^\d+\.\d+\.\d+$/;

export class SparkleSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SparkleSetupError";
  }
}

export interface SparkleDistribution {
  version: string;
  archiveName: string;
  archiveUrl: string;
  archiveSha256: string;
}

export function resolveSparkleDistribution(version: string = SPARKLE_VERSION): SparkleDistribution {
  if (!SPARKLE_VERSION_RE.test(version)) {
    throw new SparkleSetupError(
      `Sparkle version must look like X.Y.Z (without a leading v): ${version}`,
    );
  }
  const archiveName = `Sparkle-${version}.tar.xz`;
  const archiveSha256 = version === SPARKLE_VERSION ? SPARKLE_ARCHIVE_SHA256 : "";
  return {
    version,
    archiveName,
    archiveUrl: `https://github.com/sparkle-project/Sparkle/releases/download/${version}/${archiveName}`,
    archiveSha256,
  };
}

export function sparkleAppcastFileName(arch: DesktopArch): string {
  return `appcast-${arch}.xml`;
}

export function sparkleFeedUrl(
  arch: DesktopArch,
  baseUrl: string = DEFAULT_SPARKLE_FEED_BASE_URL,
): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base) {
    throw new SparkleSetupError(
      `${SPARKLE_FEED_BASE_URL_ENV} must be the base URL that hosts appcast-<arch>.xml.`,
    );
  }
  let protocol: string;
  try {
    protocol = new URL(base).protocol;
  } catch {
    throw new SparkleSetupError(
      `${SPARKLE_FEED_BASE_URL_ENV} must be an absolute HTTPS URL: ${base}`,
    );
  }
  if (protocol !== "https:") {
    throw new SparkleSetupError(`Sparkle feeds must use HTTPS (got ${protocol}).`);
  }
  return `${base}/${sparkleAppcastFileName(arch)}`;
}

export function resolveSparkleFeedBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env[SPARKLE_FEED_BASE_URL_ENV]?.trim() || DEFAULT_SPARKLE_FEED_BASE_URL;
}

function decodeSparkleKey(value: string, label: string): Buffer {
  const trimmed = value.trim();
  if (!SPARKLE_KEY_BASE64_RE.test(trimmed)) {
    throw new SparkleSetupError(
      `${label} must be a base64-encoded 32-byte Ed25519 key (Sparkle's current "new format").`,
    );
  }
  const bytes = Buffer.from(trimmed, "base64");
  if (bytes.length !== ED25519_SEED_BYTES) {
    throw new SparkleSetupError(`${label} must decode to 32 bytes.`);
  }
  return bytes;
}

export function validateSparklePrivateKey(value: string): string {
  return decodeSparkleKey(value, SPARKLE_PRIVATE_KEY_ENV).toString("base64");
}

export function deriveSparklePublicKey(privateKeyBase64: string): string {
  const seed = decodeSparkleKey(privateKeyBase64, SPARKLE_PRIVATE_KEY_ENV);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const exported = privateKey.export({ format: "jwk" });
  if (typeof exported.x !== "string") {
    throw new SparkleSetupError("Could not derive the Sparkle Ed25519 public key.");
  }
  return Buffer.from(exported.x, "base64url").toString("base64");
}

/**
 * Resolve the public key embedded into Info.plist. The private key is the
 * release secret, so a build can derive the public value from it; local builds
 * may provide the public value alone. If both are present they must match.
 */
export function resolveSparklePublicKey(env: NodeJS.ProcessEnv = process.env): string {
  const publicRaw = env[SPARKLE_PUBLIC_KEY_ENV]?.trim();
  const privateRaw = env[SPARKLE_PRIVATE_KEY_ENV]?.trim();
  let publicKey = publicRaw
    ? decodeSparkleKey(publicRaw, SPARKLE_PUBLIC_KEY_ENV).toString("base64")
    : "";
  let derived = "";
  if (privateRaw) {
    derived = deriveSparklePublicKey(validateSparklePrivateKey(privateRaw));
  }
  if (publicKey && derived && publicKey !== derived) {
    throw new SparkleSetupError(
      `${SPARKLE_PUBLIC_KEY_ENV} does not match ${SPARKLE_PRIVATE_KEY_ENV}; the app would reject its own updates.`,
    );
  }
  if (!publicKey) publicKey = derived;
  if (!publicKey) {
    throw new SparkleSetupError(
      `Sparkle signing is not configured. Set ${SPARKLE_PRIVATE_KEY_ENV} (or ${SPARKLE_PUBLIC_KEY_ENV} for a local build without update publishing).`,
    );
  }
  return publicKey;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderSparkleInfoPlist(options: {
  publicKey: string;
  feedUrl: string;
}): string {
  const publicKey = decodeSparkleKey(options.publicKey, SPARKLE_PUBLIC_KEY_ENV).toString("base64");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>SUFeedURL</key>
\t<string>${escapeXml(options.feedUrl.trim())}</string>
\t<key>SUPublicEDKey</key>
\t<string>${publicKey}</string>
\t<key>SUEnableAutomaticChecks</key>
\t<false/>
\t<key>SUAutomaticallyUpdate</key>
\t<false/>
\t<key>SUAllowsAutomaticUpdates</key>
\t<false/>
\t<key>SUVerifyUpdateBeforeExtraction</key>
\t<true/>
\t<key>SURequireSignedFeed</key>
\t<true/>
</dict>
</plist>
`;
}

export interface PreparedSparkleInfo {
  infoPlistPath: string;
  feedUrl: string;
  publicKey: string;
}

/**
 * Write the generated Info.plist Tauri auto-merges into Plexus.app. Default is
 * manual update checks: Plexus's local-only promise is not changed by a
 * background update poll the user did not ask for.
 */
export function prepareSparkleInfoPlist(options: {
  appDir: string;
  arch: DesktopArch;
  env?: NodeJS.ProcessEnv;
}): PreparedSparkleInfo {
  const publicKey = resolveSparklePublicKey(options.env);
  const feedUrl = sparkleFeedUrl(options.arch, resolveSparkleFeedBaseUrl(options.env));
  const infoPlistPath = path.join(path.resolve(options.appDir), SPARKLE_INFO_PLIST_PATH);
  mkdirSync(path.dirname(infoPlistPath), { recursive: true });
  writeFileSync(infoPlistPath, renderSparkleInfoPlist({ publicKey, feedUrl }), "utf8");
  return { infoPlistPath, feedUrl, publicKey };
}

export interface SparkleDownloadOptions {
  url: string;
  destination: string;
  log?: (message: string) => void;
}

export type DownloadSparkleArchive = (options: SparkleDownloadOptions) => Promise<void>;

export async function downloadSparkleArchive(options: SparkleDownloadOptions): Promise<void> {
  options.log?.(`downloading ${options.url}`);
  let response: Response;
  try {
    response = await fetch(options.url, { redirect: "follow" });
  } catch (error) {
    throw new SparkleSetupError(
      `Could not download Sparkle from ${options.url}: ${errorMessage(error)}. Check network access, or pre-seed the archive into the Sparkle cache.`,
    );
  }
  if (!response.ok) {
    throw new SparkleSetupError(
      `Could not download Sparkle from ${options.url}: HTTP ${response.status} ${response.statusText}.`,
    );
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length === 0) {
    throw new SparkleSetupError(`Downloaded an empty Sparkle archive from ${options.url}.`);
  }
  await writeFile(options.destination, data);
}

export interface SparkleExtractOptions {
  archivePath: string;
  destinationDir: string;
}

export type ExtractSparkleArchive = (options: SparkleExtractOptions) => void;

export function extractSparkleArchive(options: SparkleExtractOptions): void {
  mkdirSync(options.destinationDir, { recursive: true });
  const result = spawnSync("tar", ["-xf", options.archivePath, "-C", options.destinationDir], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) {
    throw new SparkleSetupError(
      `Could not extract ${path.basename(options.archivePath)}: ${result.error.message}. A working "tar" with xz support is required (macOS ships one).`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new SparkleSetupError(
      `Could not extract ${path.basename(options.archivePath)}${detail ? `: ${detail}` : ""}. Delete the cached archive and retry.`,
    );
  }
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(filePath: string): boolean {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function hasSparkleTools(binDir: string): boolean {
  return isFile(path.join(binDir, "generate_appcast")) && isFile(path.join(binDir, "sign_update"));
}

export interface EnsureSparkleOptions {
  /** `apps/desktop` workspace directory. */
  appDir: string;
  version?: string;
  /** Test seam: replace the pinned distribution. */
  distribution?: SparkleDistribution;
  /** Download cache directory (absolute, or relative to `appDir`). */
  cacheDir?: string;
  log?: (message: string) => void;
  download?: DownloadSparkleArchive;
  extract?: ExtractSparkleArchive;
}

export interface SparkleSetupResult {
  version: string;
  frameworkPath: string;
  toolsDir: string;
  archivePath: string;
  cacheDir: string;
  downloaded: boolean;
}

function stageSparkleFramework(cachePath: string, frameworkPath: string): void {
  const source = path.join(cachePath, "Sparkle.framework");
  if (!isDirectory(source)) {
    throw new SparkleSetupError(
      `Sparkle.framework is missing from the Sparkle cache at ${source}. Delete the cache and retry.`,
    );
  }
  rmSync(frameworkPath, { recursive: true, force: true });
  mkdirSync(path.dirname(frameworkPath), { recursive: true });
  cpSync(source, frameworkPath, { recursive: true, verbatimSymlinks: true });
}

/**
 * Ensure Sparkle's framework and CLI tools are available. The pinned archive is
 * cached under `apps/desktop/.cache/sparkle/`; the framework is copied to
 * `src-tauri/Sparkle.framework` where Cargo and Tauri both expect it.
 */
export async function ensureSparkleFramework(
  options: EnsureSparkleOptions,
): Promise<SparkleSetupResult> {
  const appDir = path.resolve(options.appDir);
  const distribution = options.distribution ?? resolveSparkleDistribution(options.version);
  if (!distribution.archiveSha256) {
    throw new SparkleSetupError(
      `No pinned SHA-256 for Sparkle ${distribution.version}. Add one before downloading it.`,
    );
  }
  const cacheDir = path.resolve(appDir, options.cacheDir ?? DEFAULT_SPARKLE_CACHE_DIR);
  const versionDir = path.join(cacheDir, distribution.version);
  const archivePath = path.join(cacheDir, distribution.archiveName);
  const frameworkPath = path.join(appDir, SPARKLE_FRAMEWORK_DIR);
  const toolsDir = path.join(versionDir, "bin");
  const markerPath = path.join(versionDir, ".archive-sha256");
  const log = options.log ?? (() => undefined);
  const download = options.download ?? downloadSparkleArchive;
  const extract = options.extract ?? extractSparkleArchive;

  mkdirSync(cacheDir, { recursive: true });

  let downloaded = false;
  const cachedDistribution = (): boolean => {
    try {
      return (
        readFileSync(markerPath, "utf8").trim() === distribution.archiveSha256 &&
        isDirectory(path.join(versionDir, "Sparkle.framework")) &&
        hasSparkleTools(path.join(versionDir, "bin"))
      );
    } catch {
      return false;
    }
  };

  const ensureArchive = async (): Promise<void> => {
    if (existsSync(archivePath)) {
      const actual = sha256File(archivePath);
      if (actual === distribution.archiveSha256) {
        log(`using cached ${distribution.archiveName}`);
        return;
      }
      log(`discarding checksum-mismatched Sparkle archive ${distribution.archiveName}`);
      rmSync(archivePath, { force: true });
    }
    const tempArchive = `${archivePath}.download-${process.pid}-${Date.now()}`;
    try {
      await download({ url: distribution.archiveUrl, destination: tempArchive, log });
      if (!isFile(tempArchive)) {
        throw new SparkleSetupError(
          `Sparkle download did not produce ${path.basename(tempArchive)} for ${distribution.archiveUrl}.`,
        );
      }
      const actual = sha256File(tempArchive);
      if (actual !== distribution.archiveSha256) {
        throw new SparkleSetupError(
          `Downloaded Sparkle archive checksum mismatch: expected ${distribution.archiveSha256}, got ${actual}. Delete the cached archive and retry.`,
        );
      }
      rmSync(archivePath, { force: true });
      renameSync(tempArchive, archivePath);
      downloaded = true;
      log(`cached ${distribution.archiveName} in ${path.relative(appDir, cacheDir) || "."}`);
    } catch (error) {
      rmSync(tempArchive, { force: true });
      if (error instanceof SparkleSetupError) throw error;
      throw new SparkleSetupError(
        `Could not download Sparkle ${distribution.version}: ${errorMessage(error)}.`,
      );
    }
  };

  if (!cachedDistribution()) {
    await ensureArchive();
    const extractDir = mkdtempSync(path.join(cacheDir, ".sparkle-extract-"));
    const stagingDir = mkdtempSync(path.join(cacheDir, ".sparkle-install-"));
    try {
      extract({ archivePath, destinationDir: extractDir });
      const sourceFramework = path.join(extractDir, "Sparkle.framework");
      const sourceBin = path.join(extractDir, "bin");
      if (!isDirectory(sourceFramework) || !hasSparkleTools(sourceBin)) {
        throw new SparkleSetupError(
          `Sparkle ${distribution.version} archive does not contain Sparkle.framework and bin/{generate_appcast,sign_update}.`,
        );
      }
      cpSync(sourceFramework, path.join(stagingDir, "Sparkle.framework"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      cpSync(sourceBin, path.join(stagingDir, "bin"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      writeFileSync(
        path.join(stagingDir, ".archive-sha256"),
        `${distribution.archiveSha256}\n`,
        "utf8",
      );
      rmSync(versionDir, { recursive: true, force: true });
      renameSync(stagingDir, versionDir);
      log(
        `installed Sparkle ${distribution.version} tools into ${path.relative(appDir, versionDir)}`,
      );
    } catch (error) {
      if (error instanceof SparkleSetupError) throw error;
      throw new SparkleSetupError(
        `Could not stage Sparkle ${distribution.version}: ${errorMessage(error)}. Delete ${path.relative(appDir, archivePath)} and retry.`,
      );
    } finally {
      rmSync(extractDir, { recursive: true, force: true });
      if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  if (!cachedDistribution()) {
    throw new SparkleSetupError(
      `Sparkle ${distribution.version} tools were not staged correctly at ${versionDir}. Delete the Sparkle cache and retry.`,
    );
  }
  stageSparkleFramework(versionDir, frameworkPath);
  log(
    `staged Sparkle ${distribution.version} framework at ${path.relative(appDir, frameworkPath)}`,
  );
  return {
    version: distribution.version,
    frameworkPath,
    toolsDir,
    archivePath,
    cacheDir,
    downloaded,
  };
}

export interface SparkleAppcastCommandOptions {
  archivesDir: string;
  outputPath: string;
  downloadUrlPrefix: string;
  link?: string;
}

/** Arguments for Sparkle's `generate_appcast`; the private key is read from stdin. */
export function buildSparkleAppcastArgs(options: SparkleAppcastCommandOptions): string[] {
  const prefix = options.downloadUrlPrefix.trim().replace(/\/+$/, "");
  if (!prefix) {
    throw new SparkleSetupError("The Sparkle download URL prefix must not be empty.");
  }
  const link = options.link?.trim();
  const args = [
    "--ed-key-file",
    "-",
    "--download-url-prefix",
    `${prefix}/`,
    ...(link ? ["--link", link] : []),
    "-o",
    path.resolve(options.outputPath),
    path.resolve(options.archivesDir),
  ];
  return args;
}

/**
 * Validate the generated feed before it becomes a release asset. Sparkle's
 * generator includes the version, signed enclosure, and our architecture zip;
 * refusing to upload a partial/unsigned feed keeps the update channel fail-closed.
 */
export function validateSparkleAppcast(
  xml: string,
  options: { version: string; arch: DesktopArch; requireSignedFeed?: boolean },
): void {
  const checks: Array<[string, RegExp]> = [
    ["an RSS <item>", /<item[\s>]/],
    [
      "the release version",
      new RegExp(`<sparkle:version>${escapeRegExp(options.version)}</sparkle:version>`),
    ],
    ["a signed enclosure", /sparkle:edSignature="[^"]+"/],
    [
      `the ${options.arch} update archive`,
      new RegExp(escapeRegExp(`Plexus-${options.version}-mac-${options.arch}.zip`)),
    ],
  ];
  if (options.requireSignedFeed) {
    checks.push(["a signed feed", /sparkle-signatures:/]);
  }
  const missing = checks.filter(([, check]) => !check.test(xml));
  if (missing.length > 0) {
    throw new SparkleSetupError(
      `Generated Sparkle appcast is incomplete (missing ${missing.map(([label]) => label).join(", ")}).`,
    );
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
