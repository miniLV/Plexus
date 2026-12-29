/**
 * Tauri packaging configuration, version/contract validation, and build-arg
 * planning for the desktop release scripts.
 *
 * The Rust shell owns `src-tauri/**`; packaging validates the contract it
 * depends on (`externalBin: ["binaries/node"]`,
 * `resources: {"resources/plexus": "plexus"}`) so drift fails with an
 * actionable message before spending time on staging or a Tauri build.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DesktopTarget } from "./targets.js";

export const TAURI_DIR_NAME = "src-tauri";
export const TAURI_CONFIG_RELATIVE_PATH = "src-tauri/tauri.conf.json";
export const RELEASE_DIR_NAME = "release";

export class TauriConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TauriConfigError";
  }
}

export class PackagingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackagingConfigError";
  }
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(filePath: string, label: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TauriConfigError(`Could not read ${label} at ${filePath}: ${detail}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TauriConfigError(`Could not parse ${label} at ${filePath}: ${detail}`);
  }
  if (!isRecord(value)) {
    throw new TauriConfigError(`${label} at ${filePath} must contain a JSON object.`);
  }
  return value;
}

function normalizeRelativePath(value: string): string {
  let normalized = value.trim().replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  while (normalized.length > 1 && normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  return normalized;
}

export interface TauriResourcesConfig {
  /** Normalized source → destination map for `bundle.resources` object form. */
  map: Record<string, string>;
  /** Normalized entries when `bundle.resources` uses the list form. */
  list: string[];
  raw: unknown;
}

export interface TauriConfigInfo {
  configPath: string;
  tauriDir: string;
  productName: string;
  mainBinaryName: string;
  identifier: string | null;
  /** Raw `version` value from `tauri.conf.json` (semver or package.json path). */
  versionSpec: string | null;
  /** Resolved semver, or null when Tauri falls back to `Cargo.toml`. */
  versionLiteral: string | null;
  externalBin: string[];
  resources: TauriResourcesConfig;
  bundleActive: boolean | null;
  macSigningIdentity: string | null;
  /** Raw `bundle.macOS.entitlements` value, or null when unset. */
  macEntitlements: string | null;
  /** Resolved `bundle.macOS.entitlements` path, or null when unset. */
  macEntitlementsPath: string | null;
  /** `bundle.macOS.hardenedRuntime`, or null when unset (Tauri defaults to true). */
  macHardenedRuntime: boolean | null;
  /** `bundle.macOS.frameworks` entries, normalized. */
  macFrameworks: string[];
  /** `bundle.macOS.minimumSystemVersion`, or null when unset. */
  macMinimumSystemVersion: string | null;
  raw: Record<string, unknown>;
}

function normalizeResources(raw: unknown): TauriResourcesConfig {
  if (isRecord(raw)) {
    const map: Record<string, string> = {};
    for (const [source, destination] of Object.entries(raw)) {
      if (typeof destination !== "string") continue;
      map[normalizeRelativePath(source)] = normalizeRelativePath(destination);
    }
    return { map, list: Object.keys(map), raw };
  }
  if (Array.isArray(raw)) {
    const list = raw
      .filter((entry): entry is string => typeof entry === "string")
      .map(normalizeRelativePath);
    return { map: {}, list, raw };
  }
  if (typeof raw === "string") {
    const list = [normalizeRelativePath(raw)];
    return { map: {}, list, raw };
  }
  return { map: {}, list: [], raw };
}

/**
 * Read `src-tauri/tauri.conf.json`, resolving a package.json `version` path
 * (the config uses `"version": "../package.json"` so release bumps stay in one
 * place).
 */
export function readTauriConfig(appDir: string): TauriConfigInfo {
  const tauriDir = path.join(path.resolve(appDir), TAURI_DIR_NAME);
  const configPath = path.join(tauriDir, "tauri.conf.json");
  if (!existsSync(configPath)) {
    throw new TauriConfigError(
      `Tauri shell config is missing at ${TAURI_CONFIG_RELATIVE_PATH}. The Tauri shell (apps/desktop/src-tauri) must provide tauri.conf.json before desktop artifacts can be staged or packaged.`,
    );
  }

  const raw = readJsonObject(configPath, "Tauri config");
  const bundle = isRecord(raw.bundle) ? raw.bundle : {};
  const macos = isRecord(bundle.macOS) ? bundle.macOS : {};

  const productName =
    typeof raw.productName === "string" && raw.productName.trim()
      ? raw.productName.trim()
      : "Plexus";
  const mainBinaryName =
    typeof raw.mainBinaryName === "string" && raw.mainBinaryName.trim()
      ? raw.mainBinaryName.trim()
      : "plexus";
  const identifier = typeof raw.identifier === "string" ? raw.identifier : null;

  const externalBin = Array.isArray(bundle.externalBin)
    ? bundle.externalBin.filter((entry): entry is string => typeof entry === "string")
    : [];

  let versionSpec: string | null = null;
  let versionLiteral: string | null = null;
  if (typeof raw.version === "string" && raw.version.trim()) {
    versionSpec = raw.version.trim();
    if (SEMVER_RE.test(versionSpec)) {
      versionLiteral = versionSpec;
    } else {
      // Tauri accepts a path to a package.json containing the version field.
      const versionPath = path.resolve(tauriDir, versionSpec);
      if (!existsSync(versionPath)) {
        throw new TauriConfigError(
          `tauri.conf.json version points to ${versionSpec}, but ${versionPath} does not exist.`,
        );
      }
      const versionFile = readJsonObject(versionPath, `version file ${versionSpec}`);
      if (typeof versionFile.version !== "string" || !versionFile.version.trim()) {
        throw new TauriConfigError(
          `tauri.conf.json version points to ${versionSpec}, but that file has no string "version" field.`,
        );
      }
      versionLiteral = versionFile.version.trim();
    }
  }

  const macEntitlements =
    typeof macos.entitlements === "string" && macos.entitlements.trim()
      ? macos.entitlements.trim()
      : null;
  const macEntitlementsPath = macEntitlements ? path.resolve(tauriDir, macEntitlements) : null;
  const macFrameworks = Array.isArray(macos.frameworks)
    ? macos.frameworks
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map(normalizeRelativePath)
    : [];
  const macMinimumSystemVersion =
    typeof macos.minimumSystemVersion === "string" && macos.minimumSystemVersion.trim()
      ? macos.minimumSystemVersion.trim()
      : null;

  return {
    configPath,
    tauriDir,
    productName,
    mainBinaryName,
    identifier,
    versionSpec,
    versionLiteral,
    externalBin,
    resources: normalizeResources(bundle.resources),
    bundleActive: typeof bundle.active === "boolean" ? bundle.active : null,
    macSigningIdentity: typeof macos.signingIdentity === "string" ? macos.signingIdentity : null,
    macEntitlements,
    macEntitlementsPath,
    macHardenedRuntime: typeof macos.hardenedRuntime === "boolean" ? macos.hardenedRuntime : null,
    macFrameworks,
    macMinimumSystemVersion,
    raw,
  };
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Verify the Tauri config matches the staging/packaging contract:
 *   - `bundle.externalBin` includes `binaries/node` (staged sidecar);
 *   - `bundle.resources` maps `resources/plexus` → `plexus` (staged runtime).
 */
export function validateTauriConfig(config: TauriConfigInfo): void {
  const problems: string[] = [];

  const externalBins = config.externalBin.map(normalizeRelativePath);
  if (!externalBins.includes("binaries/node")) {
    problems.push(
      `bundle.externalBin must include "binaries/node" so the staged Node 20.19.6 sidecar (src-tauri/binaries/node-<target-triple>) is bundled (found: ${externalBins.length > 0 ? externalBins.map((entry) => `"${entry}"`).join(", ") : "none"}).`,
    );
  }

  const resourceTarget = config.resources.map["resources/plexus"];
  if (resourceTarget !== "plexus") {
    if (Array.isArray(config.resources.raw) && config.resources.list.includes("resources/plexus")) {
      problems.push(
        'bundle.resources lists "resources/plexus" as an array entry, but Tauri preserves that path under $RESOURCE/resources/plexus. Use the map form {"resources/plexus": "plexus"} so the staged runtime lands at $RESOURCE/plexus.',
      );
    } else {
      problems.push(
        `bundle.resources must map "resources/plexus" to "plexus" so the staged runtime lands at $RESOURCE/plexus (found: ${JSON.stringify(config.resources.raw ?? null)}).`,
      );
    }
  }

  // tauri-build copies the resource map into the Cargo target dir as well as
  // the bundle. A binary with the same name as the resource target collides
  // with that directory (e.g. target/<triple>/release/plexus) and breaks
  // linking on macOS/Linux, so reject the known-bad combination up front.
  const explicitBinaryName =
    typeof config.raw.mainBinaryName === "string" ? config.raw.mainBinaryName.trim() : "";
  if (explicitBinaryName && resourceTarget === explicitBinaryName) {
    problems.push(
      `mainBinaryName "${explicitBinaryName}" collides with the bundle.resources target "${resourceTarget}": tauri-build copies resources into target/<triple>/<profile>/${resourceTarget}, which is also the Cargo binary output path on macOS/Linux. Keep the resource target "plexus" and rename the binary (for example "plexus-desktop") in Cargo.toml and tauri.conf.json mainBinaryName.`,
    );
  }

  if (config.macEntitlementsPath && !isRegularFile(config.macEntitlementsPath)) {
    problems.push(
      `bundle.macOS.entitlements points to "${config.macEntitlements}" (${config.macEntitlementsPath}), but that file does not exist.`,
    );
  }

  if (problems.length > 0) {
    throw new TauriConfigError(
      `Tauri config contract mismatch in ${config.configPath}:\n  - ${problems.join("\n  - ")}`,
    );
  }
}

/**
 * Target-specific launch-safety checks.
 *
 * On macOS, Tauri re-signs the bundled Node sidecar with the hardened runtime.
 * Without Node's JIT entitlements the sidecar aborts immediately at launch
 * ("Fatal process OOM in Failed to reserve virtual memory for CodeRange"), so
 * macOS packaging requires a `bundle.macOS.entitlements` file that grants
 * `com.apple.security.cs.allow-jit` (see `src-tauri/entitlements.plist`).
 */
export function validateTargetTauriConfig(config: TauriConfigInfo, target: DesktopTarget): void {
  if (target.platform !== "mac") return;
  const problems: string[] = [];

  if (!config.macEntitlements || !config.macEntitlementsPath) {
    problems.push(
      'bundle.macOS.entitlements is required for macOS packaging: Tauri re-signs the Node sidecar with the hardened runtime, and Node 20 aborts at startup without its JIT entitlements. Add "entitlements": "entitlements.plist" under bundle.macOS (including com.apple.security.cs.allow-jit).',
    );
  } else if (!isRegularFile(config.macEntitlementsPath)) {
    problems.push(
      `bundle.macOS.entitlements points to "${config.macEntitlements}" (${config.macEntitlementsPath}), but that file does not exist.`,
    );
  } else {
    let contents = "";
    try {
      contents = readFileSync(config.macEntitlementsPath, "utf8");
    } catch (error) {
      problems.push(
        `Could not read bundle.macOS.entitlements file ${config.macEntitlementsPath}: ${error instanceof Error ? error.message : String(error)}.`,
      );
    }
    if (!contents.includes("com.apple.security.cs.allow-jit")) {
      problems.push(
        `bundle.macOS.entitlements (${config.macEntitlements}) must include com.apple.security.cs.allow-jit so the re-signed Node sidecar can start with the hardened runtime.`,
      );
    }
  }

  if (
    !config.macFrameworks.some((framework) => framework.split("/").at(-1) === "Sparkle.framework")
  ) {
    problems.push(
      'bundle.macOS.frameworks must include "Sparkle.framework" so the Sparkle update framework is bundled and signed with the app.',
    );
  }

  const minimumSystemVersion = config.macMinimumSystemVersion;
  const majorVersion = minimumSystemVersion ? /^\d+/.exec(minimumSystemVersion)?.[0] : undefined;
  if (!minimumSystemVersion || !majorVersion || Number(majorVersion) < 12) {
    problems.push(
      `bundle.macOS.minimumSystemVersion must be at least 12.0 for Sparkle ${minimumSystemVersion ? `(found ${minimumSystemVersion})` : "(not set)"}; Sparkle 2.11 requires macOS 12.`,
    );
  }

  if (problems.length > 0) {
    throw new TauriConfigError(
      `macOS packaging config is not launch-safe (${config.configPath}):\n  - ${problems.join("\n  - ")}`,
    );
  }
}

/** Read the desktop workspace version from `apps/desktop/package.json`. */
export function readDesktopPackageVersion(appDir: string): string {
  const manifestPath = path.join(path.resolve(appDir), "package.json");
  let manifest: Record<string, unknown>;
  try {
    manifest = readJsonObject(manifestPath, "desktop package manifest");
  } catch (error) {
    throw new PackagingConfigError(error instanceof Error ? error.message : String(error));
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new PackagingConfigError(`Desktop manifest at ${manifestPath} has no version.`);
  }
  return manifest.version.trim();
}

/** Read `[package] version` from `src-tauri/Cargo.toml`, if present. */
export function readCargoPackageVersion(tauriDir: string): string | null {
  const cargoPath = path.join(tauriDir, "Cargo.toml");
  if (!existsSync(cargoPath)) return null;
  const text = readFileSync(cargoPath, "utf8");
  let inPackage = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      inPackage = line === "[package]";
      continue;
    }
    if (!inPackage) continue;
    const match = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (match) return match[1];
  }
  return null;
}

/**
 * Resolve the app version Tauri will stamp into bundles and verify it matches
 * the release asset version (`apps/desktop/package.json`).
 *
 * `Cargo.toml` must also carry the same version (Tauri writes it into binary
 * metadata), and a literal `version` in `tauri.conf.json` must match too. The
 * preferred config is `"version": "../package.json"`, which keeps config and
 * release names in sync automatically.
 */
export function resolveBuildVersion(config: TauriConfigInfo, desktopVersion: string): string {
  const problems: string[] = [];
  const cargoVersion = readCargoPackageVersion(config.tauriDir);

  if (cargoVersion !== null && cargoVersion !== desktopVersion) {
    problems.push(
      `src-tauri/Cargo.toml is ${cargoVersion} but apps/desktop/package.json is ${desktopVersion}; update Cargo.toml in the version bump.`,
    );
  }
  if (config.versionLiteral !== null && config.versionLiteral !== desktopVersion) {
    problems.push(
      `src-tauri/tauri.conf.json resolves to ${config.versionLiteral} but apps/desktop/package.json is ${desktopVersion}; use "version": "../package.json" or update tauri.conf.json in the version bump.`,
    );
  }
  const effective = config.versionLiteral ?? cargoVersion;
  if (effective === null) {
    problems.push(
      "could not determine the Tauri app version: tauri.conf.json has no version and src-tauri/Cargo.toml has no [package] version.",
    );
  } else if (effective !== desktopVersion && problems.length === 0) {
    problems.push(
      `Tauri would stamp version ${effective} but release artifacts use ${desktopVersion}.`,
    );
  }

  if (problems.length > 0) {
    throw new PackagingConfigError(`Desktop version mismatch:\n  - ${problems.join("\n  - ")}`);
  }
  return desktopVersion;
}

/** `apps/desktop/src-tauri/target/<triple>` (Tauri is always invoked with `--target`). */
export function resolveTauriTargetDir(appDir: string, target: DesktopTarget): string {
  return path.join(path.resolve(appDir), TAURI_DIR_NAME, "target", target.triple);
}

/** `apps/desktop/src-tauri/target/<triple>/release`, root of Tauri bundle output. */
export function resolveTauriTargetReleaseDir(appDir: string, target: DesktopTarget): string {
  return path.join(resolveTauriTargetDir(appDir, target), "release");
}

/** `apps/desktop/release`, where stable `Plexus-<version>-...` artifacts land. */
export function resolveReleaseDir(appDir: string): string {
  return path.join(path.resolve(appDir), RELEASE_DIR_NAME);
}

/** Resolve the installed Tauri CLI entry (`@tauri-apps/cli/tauri.js`). */
export function resolveTauriCliPath(appDir: string): string {
  const require = createRequire(path.join(path.resolve(appDir), "package.json"));
  try {
    return require.resolve("@tauri-apps/cli/tauri.js");
  } catch {
    throw new PackagingConfigError(
      'Tauri CLI (@tauri-apps/cli) is not installed. Run "npm ci" at the repository root.',
    );
  }
}

export interface TauriBuildArgsOptions {
  target: DesktopTarget;
  config: TauriConfigInfo;
  /** Build only an unpacked app/binary for local smoke tests. */
  unpacked?: boolean;
  /** Add `--ci` so Tauri never prompts for input. */
  ci?: boolean;
  /** Extra arguments forwarded verbatim to `tauri build`. */
  passthrough?: readonly string[];
}

/**
 * Build the `tauri build` argument list.
 *
 * Tauri is always given `--target <triple>` so outputs land in the deterministic
 * `target/<triple>/release/bundle/...` tree that artifact collection expects.
 * Bundle targets are explicit even though `tauri.conf.json` leaves targets as
 * `"all"`:
 *   - macOS: `app,dmg` (or `app` for `--dir`) so the `.app` exists to zip;
 *   - Windows: `nsis` (or `--no-bundle` for `--dir`);
 *   - Linux: `appimage,deb` (or `--no-bundle` for `--dir`).
 */
export function buildTauriBuildArgs(options: TauriBuildArgsOptions): string[] {
  const { target, config } = options;
  const unpacked = options.unpacked === true;
  const args: string[] = ["build"];
  if (options.ci) args.push("--ci");
  args.push("--target", target.triple);

  if (target.platform === "mac") {
    args.push("--bundles", unpacked ? "app" : "app,dmg");
  } else if (target.platform === "win") {
    if (unpacked) args.push("--no-bundle");
    else args.push("--bundles", "nsis");
  } else {
    if (unpacked) args.push("--no-bundle");
    else args.push("--bundles", "appimage,deb");
  }

  // `bundle.active` defaults to false in the config schema; make bundling
  // explicit if the shell config ever leaves it unset/false.
  if (config.bundleActive !== true && (!unpacked || target.platform === "mac")) {
    args.push("--config", JSON.stringify({ bundle: { active: true } }));
  }

  if (options.passthrough && options.passthrough.length > 0) {
    args.push(...options.passthrough);
  }
  return args;
}

/**
 * Tauri signing environment variables. GitHub Actions maps unset secrets to
 * empty strings; an empty `APPLE_CERTIFICATE` or `APPLE_SIGNING_IDENTITY`
 * would be treated as a configured (but invalid) credential, so blank values
 * are stripped before invoking Tauri.
 */
export const TAURI_SIGNING_ENV_KEYS = [
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_SIGNING_IDENTITY",
  "APPLE_ID",
  "APPLE_PASSWORD",
  "APPLE_TEAM_ID",
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_PATH",
  "APPLE_PROVIDER_SHORT_NAME",
  "APPLE_DEVELOPMENT_TEAM",
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  "TAURI_SIGNING_PRIVATE_KEY_PATH",
] as const;

/** Electron-builder signing env vars that Tauri does not read. */
export const LEGACY_ELECTRON_SIGNING_ENV_KEYS = [
  "CSC_LINK",
  "CSC_NAME",
  "CSC_KEY_PASSWORD",
  "CSC_KEYCHAIN",
  "CSC_IDENTITY_AUTO_DISCOVERY",
  "WIN_CSC_LINK",
  "WIN_CSC_KEY_PASSWORD",
  "APPLE_APP_SPECIFIC_PASSWORD",
] as const;

export function sanitizeTauriEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = { ...env };
  for (const key of TAURI_SIGNING_ENV_KEYS) {
    const value = sanitized[key];
    if (value !== undefined && value.trim() === "") {
      delete sanitized[key];
    }
  }
  return sanitized;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function configuredKeys(env: NodeJS.ProcessEnv, keys: readonly string[]): string[] {
  return keys.filter((key) => envValue(env, key) !== undefined);
}

/**
 * Human-readable signing summary for packaging logs, plus warnings for
 * Electron-style variables that Tauri ignores (the release workflow needs
 * Tauri's Apple/Windows signing variables instead).
 */
export function describeTauriSigningEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  config?: TauriConfigInfo,
): string[] {
  const lines: string[] = [];

  const macEnvIdentity = configuredKeys(env, ["APPLE_CERTIFICATE", "APPLE_SIGNING_IDENTITY"]);
  let macSigning: string;
  if (macEnvIdentity.length > 0) {
    macSigning = `configured via environment (${macEnvIdentity.join(", ")})`;
  } else if (config?.macSigningIdentity === "-") {
    macSigning = 'ad-hoc (bundle.macOS.signingIdentity = "-")';
  } else if (config?.macSigningIdentity) {
    macSigning = `bundle.macOS.signingIdentity = ${config.macSigningIdentity}`;
  } else {
    macSigning = "unspecified (Tauri default)";
  }

  const appleIdGroup = ["APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"] as const;
  const apiKeyGroup = ["APPLE_API_KEY", "APPLE_API_KEY_PATH", "APPLE_API_ISSUER"] as const;
  let notarization = "disabled";
  if (configuredKeys(env, appleIdGroup).length === appleIdGroup.length) {
    notarization = "enabled (Apple ID)";
  } else if (configuredKeys(env, apiKeyGroup).length === apiKeyGroup.length) {
    notarization = "enabled (App Store Connect API key)";
  }

  lines.push(`macOS signing: ${macSigning}`);
  lines.push(`macOS notarization: ${notarization}`);
  lines.push(
    "Windows signing: Tauri config only (bundle.windows certificateThumbprint/signCommand); WIN_CSC_* is not read by Tauri",
  );

  const legacy = configuredKeys(env, LEGACY_ELECTRON_SIGNING_ENV_KEYS);
  if (legacy.length > 0) {
    lines.push(
      `warning: Electron signing variable(s) ${legacy.join(", ")} are ignored by Tauri. Configure Tauri signing instead (APPLE_CERTIFICATE/APPLE_SIGNING_IDENTITY, APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID or APPLE_API_*, and bundle.windows in tauri.conf.json).`,
    );
  }

  for (const [label, group] of [
    ["Apple ID notarization", appleIdGroup],
    ["App Store Connect API key notarization", apiKeyGroup],
  ] as const) {
    const present = configuredKeys(env, group);
    if (present.length > 0 && present.length < group.length) {
      const missing = group.filter((key) => envValue(env, key) === undefined);
      lines.push(
        `warning: incomplete ${label} credentials: missing ${missing.join(", ")}. Set all of ${group.join(", ")} or unset the partial values.`,
      );
    }
  }

  return lines;
}
