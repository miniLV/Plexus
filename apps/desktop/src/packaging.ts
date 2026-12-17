import type { Configuration } from "electron-builder";

/** Reverse-DNS app id shared by the macOS bundle and Windows installer. */
export const APP_ID = "com.minilv.plexus";
export const PRODUCT_NAME = "Plexus";
export const APP_COPYRIGHT = "Copyright © Plexus contributors";
export const LINUX_MAINTAINER = "Plexus contributors <miniLV@users.noreply.github.com>";
export const LINUX_SYNOPSIS = "Local dashboard for managing AI agent configuration";
export const LINUX_DESCRIPTION =
  "Plexus is a local-first dashboard that keeps Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, and OpenCode rules, MCP servers, and skills in sync.";

/**
 * Staging root copied into Electron's resources directory. It must contain
 * only the `plexus/` runtime directory: electron-builder's file copier skips a
 * root-level `node_modules`, so the runtime cannot be copied directly from
 * the project root.
 */
export const DEFAULT_RUNTIME_SOURCE_DIR = ".packaging/resources";
/** Staged CLI + dashboard runtime copied to `<resources>/plexus`. */
export const DEFAULT_STAGE_DIR = ".packaging/resources/plexus";
/** Directory electron-builder writes installers/archives into. */
export const DEFAULT_RELEASE_DIR = "release";

export type MacSigningMode = "signed" | "ad-hoc" | "none";
export type MacNotarizationMethod = "apple-id" | "api-key" | "keychain-profile";

export interface SigningPlan {
  /** How macOS app bundles are signed. */
  macSigning: MacSigningMode;
  macNotarization: boolean;
  macNotarizationMethod: MacNotarizationMethod | null;
  windowsSigning: boolean;
  warnings: string[];
}

export class PackagingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackagingConfigError";
  }
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

const BUILDER_SIGNING_ENV_KEYS = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "CSC_NAME",
  "CSC_KEYCHAIN",
  "CSC_IDENTITY_AUTO_DISCOVERY",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
  "APPLE_KEYCHAIN_PROFILE",
  "APPLE_KEYCHAIN",
  "WIN_CSC_LINK",
  "WIN_CSC_KEY_PASSWORD",
] as const;

/**
 * electron-builder reads signing credentials directly from the process env,
 * unlike `resolveSigningPlan()` which treats empty/whitespace values as unset.
 * GitHub Actions exposes unset secrets as empty strings, and electron-builder
 * interprets an empty `CSC_LINK` as a certificate path ("<project> not a
 * file") instead of "no credentials". Strip those empty signing values for the
 * child process so an unconfigured release stays ad-hoc/unsigned.
 */
export function sanitizeBuilderEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized = { ...env };
  for (const key of BUILDER_SIGNING_ENV_KEYS) {
    const value = sanitized[key];
    if (value !== undefined && value.trim() === "") {
      delete sanitized[key];
    }
  }
  return sanitized;
}

function missingVars(
  env: NodeJS.ProcessEnv,
  group: readonly string[],
): { present: string[]; missing: string[] } {
  const present = group.filter((key) => envValue(env, key) !== undefined);
  const missing = group.filter((key) => envValue(env, key) === undefined);
  return { present, missing };
}

const APPLE_ID_GROUP = ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"] as const;
const APPLE_API_KEY_GROUP = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"] as const;

/**
 * Decide how this build is signed and notarized from the environment.
 *
 * No signing secrets are configured in the repository, so the default must
 * keep producing launchable artifacts:
 *   - without signing secrets: ad-hoc signed (`identity: "-"`), which is what
 *     Apple Silicon requires to launch an app bundle and is not a Developer ID
 *     signature; `CSC_IDENTITY_AUTO_DISCOVERY=false` opts out to a completely
 *     unsigned bundle (`identity: null`);
 *   - explicit `CSC_LINK`/`CSC_NAME`/`CSC_IDENTITY_AUTO_DISCOVERY=true`: real
 *     Developer ID signing (certificate from env or login keychain);
 *   - notarization only runs when macOS signing is configured *and* complete
 *     Apple notarization credentials are present.
 */
export function resolveSigningPlan(env: NodeJS.ProcessEnv = process.env): SigningPlan {
  const warnings: string[] = [];

  const cscLink = envValue(env, "CSC_LINK");
  const cscName = envValue(env, "CSC_NAME");
  const winCscLink = envValue(env, "WIN_CSC_LINK");
  const cscKeyPassword = envValue(env, "CSC_KEY_PASSWORD");
  const winCscKeyPassword = envValue(env, "WIN_CSC_KEY_PASSWORD");
  const autoDiscovery = envValue(env, "CSC_IDENTITY_AUTO_DISCOVERY")?.toLowerCase();

  let macSigning: MacSigningMode;
  if (cscLink || cscName) {
    macSigning = "signed";
  } else if (autoDiscovery === "false") {
    macSigning = "none";
  } else if (autoDiscovery === "true") {
    macSigning = "signed";
  } else {
    macSigning = "ad-hoc";
  }

  if (cscKeyPassword && !cscLink && !cscName && macSigning !== "none") {
    warnings.push(
      "CSC_KEY_PASSWORD is set but CSC_LINK/CSC_NAME is not; macOS signing is not configured.",
    );
  }
  if (winCscKeyPassword && !winCscLink && !cscLink) {
    warnings.push(
      "WIN_CSC_KEY_PASSWORD is set but WIN_CSC_LINK is not; Windows signing is not configured.",
    );
  }

  const appleId = missingVars(env, APPLE_ID_GROUP);
  if (appleId.present.length > 0 && appleId.missing.length > 0) {
    throw new PackagingConfigError(
      `Incomplete Apple notarization credentials: missing ${appleId.missing.join(", ")}. Set all of ${APPLE_ID_GROUP.join(", ")} or unset the partial values to skip notarization.`,
    );
  }

  const appleApiKey = missingVars(env, APPLE_API_KEY_GROUP);
  if (appleApiKey.present.length > 0 && appleApiKey.missing.length > 0) {
    throw new PackagingConfigError(
      `Incomplete App Store Connect API key credentials: missing ${appleApiKey.missing.join(", ")}. Set all of ${APPLE_API_KEY_GROUP.join(", ")} or unset the partial values to skip notarization.`,
    );
  }

  const keychainProfile = envValue(env, "APPLE_KEYCHAIN_PROFILE");
  if (envValue(env, "APPLE_KEYCHAIN") && !keychainProfile) {
    throw new PackagingConfigError(
      "APPLE_KEYCHAIN is set but APPLE_KEYCHAIN_PROFILE is missing. Set APPLE_KEYCHAIN_PROFILE to the stored notarytool profile name.",
    );
  }

  const appleIdReady = appleId.present.length === APPLE_ID_GROUP.length;
  const apiKeyReady = appleApiKey.present.length === APPLE_API_KEY_GROUP.length;
  if (appleIdReady && apiKeyReady) {
    warnings.push(
      "Both Apple ID and App Store Connect API key notarization credentials are set; Apple ID credentials take precedence.",
    );
  }

  let macNotarizationMethod: MacNotarizationMethod | null = null;
  if (appleIdReady) macNotarizationMethod = "apple-id";
  else if (apiKeyReady) macNotarizationMethod = "api-key";
  else if (keychainProfile) macNotarizationMethod = "keychain-profile";

  if (macNotarizationMethod && macSigning !== "signed") {
    throw new PackagingConfigError(
      "Apple notarization credentials are set, but macOS signing is not configured. Set CSC_LINK/CSC_NAME (or CSC_IDENTITY_AUTO_DISCOVERY=true) so the app is signed before notarization, or unset the Apple credentials to build an unsigned artifact.",
    );
  }

  if (macSigning === "signed" && !macNotarizationMethod) {
    warnings.push(
      "macOS app will be signed but not notarized; set APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID (or App Store Connect API key / keychain profile) to notarize.",
    );
  }

  return {
    macSigning,
    macNotarization: macNotarizationMethod !== null,
    macNotarizationMethod,
    windowsSigning: Boolean(winCscLink || cscLink),
    warnings,
  };
}

export interface BuildConfigOptions {
  /** Path to an unpacked Electron distribution to reuse instead of downloading. */
  electronDist?: string;
  /** Directory containing the staged `plexus/` runtime, relative to the app dir. */
  runtimeSourceDir?: string;
  releaseDir?: string;
}

/**
 * Build the electron-builder configuration from the signing plan.
 *
 * The packaged app contains only `dist/`, `package.json`, and `assets/` inside
 * the asar; the self-contained Plexus CLI + Next.js dashboard is copied to
 * `<resources>/plexus` via `extraResources` and resolved at runtime.
 */
export function createBuilderConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: BuildConfigOptions = {},
): Configuration {
  const plan = resolveSigningPlan(env);
  const runtimeSourceDir = options.runtimeSourceDir ?? DEFAULT_RUNTIME_SOURCE_DIR;
  const releaseDir = options.releaseDir ?? DEFAULT_RELEASE_DIR;

  const config: Configuration = {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    copyright: APP_COPYRIGHT,
    directories: {
      output: releaseDir,
      buildResources: "build",
    },
    // Only ship the compiled Electron shell in app.asar. Its runtime
    // dependencies live in `<resources>/plexus`, so production node_modules
    // must not be collected into the archive.
    files: ["dist/**/*", "package.json", "!node_modules/**"],
    // The runtime source directory holds `plexus/` and is copied verbatim into
    // Electron's resources directory (`<resources>/plexus`). Copying from its
    // parent avoids electron-builder's root-`node_modules` filter.
    extraResources: [
      { from: "assets", to: "assets" },
      { from: runtimeSourceDir, to: "." },
    ],
    asar: true,
    npmRebuild: false,
    mac: {
      category: "public.app-category.developer-tools",
      target: ["dmg", "zip"],
      identity:
        plan.macSigning === "signed" ? undefined : plan.macSigning === "ad-hoc" ? "-" : null,
      hardenedRuntime: plan.macSigning === "signed",
      notarize: plan.macNotarization,
      artifactName: "Plexus-${version}-mac-${arch}.${ext}",
    },
    win: {
      target: ["nsis"],
      signExecutable: plan.windowsSigning,
      artifactName: "Plexus-${version}-win-${arch}.${ext}",
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: PRODUCT_NAME,
      artifactName: "Plexus-${version}-win-${arch}-setup.${ext}",
    },
    linux: {
      target: ["AppImage", "deb"],
      category: "Development",
      executableName: "plexus",
      // Match the .desktop filename/StartupWMClass to Electron's `desktopName`
      // (in apps/desktop/package.json) so Linux desktops associate the window.
      syncDesktopName: true,
      icon: "icons",
      maintainer: LINUX_MAINTAINER,
      vendor: PRODUCT_NAME,
      synopsis: LINUX_SYNOPSIS,
      description: LINUX_DESCRIPTION,
      artifactName: "Plexus-${version}-linux-${arch}.${ext}",
    },
  };

  return options.electronDist ? { ...config, electronDist: options.electronDist } : config;
}

const PLATFORM_FLAGS: Record<string, NodeJS.Platform> = {
  "--mac": "darwin",
  "-m": "darwin",
  "--win": "win32",
  "-w": "win32",
  "--linux": "linux",
  "-l": "linux",
};

const ARCH_FLAGS: Record<string, string> = {
  "--x64": "x64",
  "--arm64": "arm64",
  "--ia32": "ia32",
  "--universal": "universal",
  "--armv7l": "armv7l",
  "--ppc64": "ppc64",
  "--loong64": "loong64",
};

export interface LocalElectronDistOptions {
  /** Extra CLI args forwarded to electron-builder. */
  args: readonly string[];
  platform: NodeJS.Platform;
  arch: string;
  expectedVersion: string;
  localVersion: string | null;
  exists: boolean;
}

/**
 * electron-builder can reuse the Electron installed by `npm ci` instead of
 * downloading another copy, but only when the requested target matches the
 * host platform/arch and version (the unpacked `electron/dist` is host-only).
 */
export function canReuseLocalElectronDist(options: LocalElectronDistOptions): boolean {
  const expected = options.expectedVersion.trim();
  const local = options.localVersion?.trim() ?? "";
  if (!options.exists || !expected || expected !== local) return false;

  const platforms = new Set<NodeJS.Platform>();
  const arches = new Set<string>();
  for (const arg of options.args) {
    const platform = PLATFORM_FLAGS[arg];
    if (platform) platforms.add(platform);
    const arch = ARCH_FLAGS[arg];
    if (arch) arches.add(arch);
  }
  const selectedPlatforms = platforms.size > 0 ? [...platforms] : [options.platform];
  const selectedArches = arches.size > 0 ? [...arches] : [options.arch];

  return (
    selectedPlatforms.length === 1 &&
    selectedPlatforms[0] === options.platform &&
    selectedArches.length === 1 &&
    selectedArches[0] === options.arch
  );
}
