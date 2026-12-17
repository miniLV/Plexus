/**
 * Desktop target selection and CLI flag parsing for the Tauri packaging, dev,
 * and staging scripts.
 *
 * A "target" is the platform/arch pair the desktop app is built for; Tauri and
 * the Node sidecar name both key off its Rust target triple. Everything in this
 * module is pure so tests can cover the whole flag/target matrix without
 * touching the filesystem or invoking Tauri.
 */

export type DesktopPlatform = "mac" | "win" | "linux";
export type DesktopArch = "arm64" | "x64";

export interface DesktopTarget {
  platform: DesktopPlatform;
  arch: DesktopArch;
  /** Rust target triple: `cargo`/`tauri --target` and `binaries/node-<triple>`. */
  triple: string;
}

export class DesktopTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DesktopTargetError";
  }
}

/**
 * The four targets shipped by the release matrix. Deliberately exhaustive:
 * Node's sidecar archives and the Tauri release asset names are only defined
 * for these combinations, so anything else fails fast with a clear error.
 */
export const SUPPORTED_TARGETS: readonly DesktopTarget[] = [
  { platform: "mac", arch: "arm64", triple: "aarch64-apple-darwin" },
  { platform: "mac", arch: "x64", triple: "x86_64-apple-darwin" },
  { platform: "win", arch: "x64", triple: "x86_64-pc-windows-msvc" },
  { platform: "linux", arch: "x64", triple: "x86_64-unknown-linux-gnu" },
];

export const SUPPORTED_TARGET_SUMMARY = "mac arm64, mac x64, win x64, linux x64";

const PLATFORM_LABELS: Record<DesktopPlatform, string> = {
  mac: "macOS",
  win: "Windows",
  linux: "Linux",
};

export function platformLabel(platform: DesktopPlatform): string {
  return PLATFORM_LABELS[platform];
}

/** Validate a platform/arch pair and return its Tauri target descriptor. */
export function resolveDesktopTarget(platform: DesktopPlatform, arch: DesktopArch): DesktopTarget {
  const target = SUPPORTED_TARGETS.find(
    (candidate) => candidate.platform === platform && candidate.arch === arch,
  );
  if (!target) {
    throw new DesktopTargetError(
      `Unsupported desktop target "${platform}/${arch}". Supported targets: ${SUPPORTED_TARGET_SUMMARY}.`,
    );
  }
  return target;
}

/** Map a Node.js `process.platform` value to a desktop platform. */
export function platformFromNodePlatform(nodePlatform: string): DesktopPlatform | null {
  switch (nodePlatform) {
    case "darwin":
      return "mac";
    case "win32":
      return "win";
    case "linux":
      return "linux";
    default:
      return null;
  }
}

/** Map a Node.js `process.arch` value to a desktop architecture. */
export function archFromNodeArch(nodeArch: string): DesktopArch | null {
  switch (nodeArch) {
    case "arm64":
      return "arm64";
    case "x64":
      return "x64";
    default:
      return null;
  }
}

export interface HostInfo {
  hostPlatform?: string;
  hostArch?: string;
}

/** Resolve and validate the desktop target matching the current host. */
export function resolveHostTarget(host: HostInfo = {}): DesktopTarget {
  const hostPlatform = host.hostPlatform ?? process.platform;
  const hostArch = host.hostArch ?? process.arch;
  const platform = platformFromNodePlatform(hostPlatform);
  if (!platform) {
    throw new DesktopTargetError(
      `Unsupported host platform "${hostPlatform}". Tauri packaging is supported on macOS, Windows, and Linux.`,
    );
  }
  const arch = archFromNodeArch(hostArch);
  if (!arch) {
    throw new DesktopTargetError(
      `Unsupported host architecture "${hostArch}". Supported architectures: arm64, x64.`,
    );
  }
  try {
    return resolveDesktopTarget(platform, arch);
  } catch (error) {
    throw new DesktopTargetError(
      `Unsupported host target "${platform}/${arch}" (${platformLabel(platform)} ${arch}). Supported targets: ${SUPPORTED_TARGET_SUMMARY}.`,
    );
  }
}

export interface ParsedDesktopArgs {
  platform?: DesktopPlatform;
  arch?: DesktopArch;
  /** Build only an unpacked app/binary for local smoke tests instead of installers. */
  dir: boolean;
  /** Skip the root `npm run build` before staging. */
  skipBuild: boolean;
  help: boolean;
  /** Arguments after `--`, forwarded to the Tauri CLI. */
  passthrough: string[];
}

const UNSUPPORTED_ARCH_FLAGS = new Set([
  "--ia32",
  "--universal",
  "--armv7l",
  "--ppc64",
  "--loong64",
]);

function setPlatform(current: DesktopPlatform | undefined, next: DesktopPlatform): DesktopPlatform {
  if (current && current !== next) {
    throw new DesktopTargetError("Specify only one platform flag (--mac, --win, or --linux).");
  }
  return next;
}

function setArch(current: DesktopArch | undefined, next: DesktopArch): DesktopArch {
  if (current && current !== next) {
    throw new DesktopTargetError("Specify only one architecture flag (--arm64 or --x64).");
  }
  return next;
}

/**
 * Parse the shared desktop flags. Unknown flags fail loudly (Tauri CLI flags
 * belong after `--`) so a typo cannot silently build the wrong target.
 */
export function parseDesktopArgs(argv: readonly string[]): ParsedDesktopArgs {
  const parsed: ParsedDesktopArgs = {
    dir: false,
    skipBuild: false,
    help: false,
    passthrough: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      parsed.passthrough.push(...argv.slice(index + 1));
      break;
    }
    switch (arg) {
      case "--help":
      case "-h":
        parsed.help = true;
        break;
      case "--mac":
      case "-m":
        parsed.platform = setPlatform(parsed.platform, "mac");
        break;
      case "--win":
      case "-w":
        parsed.platform = setPlatform(parsed.platform, "win");
        break;
      case "--linux":
      case "-l":
        parsed.platform = setPlatform(parsed.platform, "linux");
        break;
      case "--arm64":
        parsed.arch = setArch(parsed.arch, "arm64");
        break;
      case "--x64":
        parsed.arch = setArch(parsed.arch, "x64");
        break;
      case "--dir":
        parsed.dir = true;
        break;
      case "--skip-build":
        parsed.skipBuild = true;
        break;
      default:
        if (UNSUPPORTED_ARCH_FLAGS.has(arg)) {
          throw new DesktopTargetError(
            `Unsupported architecture flag "${arg}". Supported targets: ${SUPPORTED_TARGET_SUMMARY}.`,
          );
        }
        if (arg.startsWith("-")) {
          throw new DesktopTargetError(
            `Unknown option "${arg}". Valid options: --mac/-m, --win/-w, --linux/-l, --arm64, --x64, --dir, --skip-build, --help/-h. Pass Tauri CLI options after "--".`,
          );
        }
        throw new DesktopTargetError(
          `Unexpected argument "${arg}". Pass Tauri CLI arguments after "--".`,
        );
    }
  }

  return parsed;
}

/** Architecture used when only a platform flag is given. */
function defaultArchForPlatform(platform: DesktopPlatform, hostArch: DesktopArch): DesktopArch {
  if (platform === "mac") return hostArch;
  return "x64";
}

export type TargetSelectionOptions = HostInfo;

/**
 * Resolve the target for packaging. Tauri installers are host-platform only:
 * macOS builds run on macOS, Windows on Windows, Linux on Linux. Cross-arch
 * macOS builds (for example `--mac --x64` on Apple Silicon) are allowed when
 * the Rust target is installed, mirroring the release matrix.
 */
export function selectPackageTarget(
  args: Pick<ParsedDesktopArgs, "platform" | "arch">,
  host: TargetSelectionOptions = {},
): DesktopTarget {
  const hostTarget = resolveHostTarget(host);
  const platform = args.platform ?? hostTarget.platform;
  const arch =
    args.arch ??
    (platform === hostTarget.platform
      ? hostTarget.arch
      : defaultArchForPlatform(platform, hostTarget.arch));

  if (platform !== hostTarget.platform) {
    throw new DesktopTargetError(
      `Cannot package ${platform}/${arch} on a ${hostTarget.platform} host: Tauri bundles must be built on the target platform. Run this command on a ${platformLabel(platform)} runner (the release workflow uses one runner per platform/arch).`,
    );
  }
  return resolveDesktopTarget(platform, arch);
}

/**
 * Resolve the target for staging. Staging only copies files and downloads a
 * Node archive, so it may prepare another supported platform/arch up front
 * (useful for smoke checks); the Tauri build itself still requires the host
 * platform.
 */
export function selectStageTarget(
  args: Pick<ParsedDesktopArgs, "platform" | "arch">,
  host: TargetSelectionOptions = {},
): DesktopTarget {
  const hostTarget = resolveHostTarget(host);
  const platform = args.platform ?? hostTarget.platform;
  const arch =
    args.arch ??
    (platform === hostTarget.platform
      ? hostTarget.arch
      : defaultArchForPlatform(platform, hostTarget.arch));
  return resolveDesktopTarget(platform, arch);
}

/**
 * Resolve the target for `tauri dev`, which builds the host target. Explicit
 * flags must therefore match the host.
 */
export function selectDevTarget(
  args: Pick<ParsedDesktopArgs, "platform" | "arch">,
  host: TargetSelectionOptions = {},
): DesktopTarget {
  const hostTarget = resolveHostTarget(host);
  if (args.platform && args.platform !== hostTarget.platform) {
    throw new DesktopTargetError(
      `tauri dev builds the host target (${hostTarget.platform}/${hostTarget.arch}); it cannot run for ${args.platform}. Use "npm run dist -- --${args.platform} --${args.arch ?? "x64"}" on a ${platformLabel(args.platform)} runner instead.`,
    );
  }
  if (args.arch && args.arch !== hostTarget.arch) {
    throw new DesktopTargetError(
      `tauri dev builds the host architecture (${hostTarget.platform}/${hostTarget.arch}); it cannot run for ${args.arch}. Use "npm run dist -- --${args.platform ?? hostTarget.platform} --${args.arch}" to cross-build.`,
    );
  }
  return hostTarget;
}
