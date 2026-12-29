import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PackagingConfigError,
  TauriConfigError,
  buildTauriBuildArgs,
  describeTauriSigningEnvironment,
  readCargoPackageVersion,
  readDesktopPackageVersion,
  readTauriConfig,
  resolveBuildVersion,
  resolveReleaseDir,
  resolveTauriCliPath,
  resolveTauriTargetReleaseDir,
  sanitizeTauriEnvironment,
  validateTargetTauriConfig,
  validateTauriConfig,
} from "../src/packaging.js";
import { resolveDesktopTarget } from "../src/targets.js";
import { cleanupTempDirs, makeTempDir, writeFile, writeJson } from "./helpers.js";

interface FixtureOptions {
  config?: Record<string, unknown> | null;
  version?: string;
  cargoVersion?: string | null;
  includeCargo?: boolean;
}

const DEFAULT_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
</dict></plist>
`;

function writeTauriFixture(appDir: string, options: FixtureOptions = {}): void {
  const version = options.version ?? "1.2.3";
  writeJson(path.join(appDir, "package.json"), {
    name: "plexus-agent-config-desktop",
    version,
  });

  if (options.config !== null) {
    writeJson(
      path.join(appDir, "src-tauri", "tauri.conf.json"),
      options.config ?? {
        productName: "Plexus",
        mainBinaryName: "plexus-desktop",
        version: "../package.json",
        identifier: "com.minilv.plexus",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
          macOS: {
            signingIdentity: "-",
            hardenedRuntime: true,
            entitlements: "entitlements.plist",
            minimumSystemVersion: "12.0",
            frameworks: ["Sparkle.framework"],
          },
        },
      },
    );
  }
  writeFile(path.join(appDir, "src-tauri", "entitlements.plist"), DEFAULT_ENTITLEMENTS);

  const includeCargo = options.includeCargo ?? options.cargoVersion !== null;
  if (includeCargo) {
    const cargoVersion = options.cargoVersion ?? version;
    writeFile(
      path.join(appDir, "src-tauri", "Cargo.toml"),
      `[package]\nname = "plexus"\nversion = "${cargoVersion}"\nedition = "2021"\n\n[dependencies]\ntauri = "2"\n`,
    );
  }
}

afterEach(cleanupTempDirs);

describe("readTauriConfig", () => {
  it("reads product, binary, version path, resources, externalBin, and signing identity", () => {
    const appDir = makeTempDir("plexus-cfg-");
    writeTauriFixture(appDir);

    const config = readTauriConfig(appDir);
    expect(config.productName).toBe("Plexus");
    expect(config.mainBinaryName).toBe("plexus-desktop");
    expect(config.identifier).toBe("com.minilv.plexus");
    expect(config.versionSpec).toBe("../package.json");
    expect(config.versionLiteral).toBe("1.2.3");
    expect(config.externalBin).toEqual(["binaries/node"]);
    expect(config.resources.map).toEqual({ "resources/plexus": "plexus" });
    expect(config.bundleActive).toBe(true);
    expect(config.macSigningIdentity).toBe("-");
    expect(config.macEntitlements).toBe("entitlements.plist");
    expect(config.macEntitlementsPath).toBe(path.join(appDir, "src-tauri", "entitlements.plist"));
    expect(config.macHardenedRuntime).toBe(true);
    expect(config.macFrameworks).toEqual(["Sparkle.framework"]);
    expect(config.macMinimumSystemVersion).toBe("12.0");
  });

  it("reads the renamed plexus-desktop main binary", () => {
    const appDir = makeTempDir("plexus-cfg-renamed-binary-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        mainBinaryName: "plexus-desktop",
        version: "../package.json",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(readTauriConfig(appDir).mainBinaryName).toBe("plexus-desktop");
    expect(() => validateTauriConfig(readTauriConfig(appDir))).not.toThrow();
  });

  it("normalizes ./ prefixes and trailing slashes in resources and externalBin", () => {
    const appDir = makeTempDir("plexus-cfg-normalize-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "./resources/plexus/": "./plexus/" },
          externalBin: ["./binaries/node"],
        },
      },
    });

    const config = readTauriConfig(appDir);
    expect(config.resources.map).toEqual({ "resources/plexus": "plexus" });
    expect(config.externalBin).toEqual(["./binaries/node"]);
    expect(() => validateTauriConfig(config)).not.toThrow();
  });

  it("accepts a literal version and records a missing one for Cargo fallback", () => {
    const literalDir = makeTempDir("plexus-cfg-literal-");
    writeTauriFixture(literalDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    const literal = readTauriConfig(literalDir);
    expect(literal.versionSpec).toBe("1.2.3");
    expect(literal.versionLiteral).toBe("1.2.3");

    const cargoDir = makeTempDir("plexus-cfg-no-version-");
    writeTauriFixture(cargoDir, {
      config: {
        productName: "Plexus",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    const cargo = readTauriConfig(cargoDir);
    expect(cargo.versionSpec).toBeNull();
    expect(cargo.versionLiteral).toBeNull();
    expect(resolveBuildVersion(cargo, "1.2.3")).toBe("1.2.3");
  });

  it("fails clearly when tauri.conf.json is missing", () => {
    const appDir = makeTempDir("plexus-cfg-missing-");
    writeTauriFixture(appDir, { config: null });
    expect(() => readTauriConfig(appDir)).toThrow(TauriConfigError);
    expect(() => readTauriConfig(appDir)).toThrow(/tauri\.conf\.json/);
  });

  it("fails when the version path does not exist or has no version", () => {
    const missingPathDir = makeTempDir("plexus-cfg-bad-version-path-");
    writeTauriFixture(missingPathDir, {
      config: { productName: "Plexus", version: "../does-not-exist.json", bundle: {} },
    });
    expect(() => readTauriConfig(missingPathDir)).toThrow(/does not exist/);

    const noVersionDir = makeTempDir("plexus-cfg-no-version-field-");
    writeTauriFixture(noVersionDir, {
      config: { productName: "Plexus", version: "../other.json", bundle: {} },
    });
    writeJson(path.join(noVersionDir, "other.json"), { name: "other" });
    expect(() => readTauriConfig(noVersionDir)).toThrow(/no string "version" field/);
  });
});

describe("validateTauriConfig", () => {
  it("accepts the contract declared by the Tauri shell", () => {
    const appDir = makeTempDir("plexus-contract-");
    writeTauriFixture(appDir);
    expect(() => validateTauriConfig(readTauriConfig(appDir))).not.toThrow();
  });

  it("fails when bundle.externalBin does not include binaries/node", () => {
    const appDir = makeTempDir("plexus-contract-ext-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/other"],
        },
      },
    });
    expect(() => validateTauriConfig(readTauriConfig(appDir))).toThrow(
      /bundle\.externalBin must include "binaries\/node"/,
    );
  });

  it("rejects a mainBinaryName that collides with the plexus resource target", () => {
    const appDir = makeTempDir("plexus-contract-collision-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        mainBinaryName: "plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(() => validateTauriConfig(readTauriConfig(appDir))).toThrow(TauriConfigError);
    expect(() => validateTauriConfig(readTauriConfig(appDir))).toThrow(
      /mainBinaryName "plexus" collides with the bundle\.resources target "plexus"[\s\S]*plexus-desktop/,
    );
  });

  it("fails when resources use the list form or map to the wrong destination", () => {
    const listDir = makeTempDir("plexus-contract-list-");
    writeTauriFixture(listDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: ["resources/plexus"],
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(() => validateTauriConfig(readTauriConfig(listDir))).toThrow(
      /\$RESOURCE\/resources\/plexus[\s\S]*\{"resources\/plexus": "plexus"\}/,
    );

    const wrongMapDir = makeTempDir("plexus-contract-map-");
    writeTauriFixture(wrongMapDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "runtime" },
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(() => validateTauriConfig(readTauriConfig(wrongMapDir))).toThrow(
      /must map "resources\/plexus" to "plexus"/,
    );
  });
});

describe("validateTargetTauriConfig", () => {
  it("accepts the macOS entitlements file required for the re-signed Node sidecar", () => {
    const appDir = makeTempDir("plexus-target-mac-");
    writeTauriFixture(appDir);
    const config = readTauriConfig(appDir);
    expect(() =>
      validateTargetTauriConfig(config, resolveDesktopTarget("mac", "arm64")),
    ).not.toThrow();
  });

  it("only enforces entitlements for macOS targets", () => {
    const appDir = makeTempDir("plexus-target-linux-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        mainBinaryName: "plexus-desktop",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    const config = readTauriConfig(appDir);
    expect(config.macEntitlements).toBeNull();
    expect(() =>
      validateTargetTauriConfig(config, resolveDesktopTarget("linux", "x64")),
    ).not.toThrow();
    expect(() =>
      validateTargetTauriConfig(config, resolveDesktopTarget("win", "x64")),
    ).not.toThrow();
    expect(() => validateTargetTauriConfig(config, resolveDesktopTarget("mac", "arm64"))).toThrow(
      /bundle\.macOS\.entitlements is required for macOS packaging/,
    );
  });

  it("requires the Sparkle framework and a macOS 12+ deployment target", () => {
    const missingFrameworkDir = makeTempDir("plexus-target-no-sparkle-");
    writeTauriFixture(missingFrameworkDir, {
      config: {
        productName: "Plexus",
        mainBinaryName: "plexus-desktop",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
          macOS: {
            signingIdentity: "-",
            hardenedRuntime: true,
            entitlements: "entitlements.plist",
            minimumSystemVersion: "12.0",
          },
        },
      },
    });
    expect(() =>
      validateTargetTauriConfig(
        readTauriConfig(missingFrameworkDir),
        resolveDesktopTarget("mac", "arm64"),
      ),
    ).toThrow(/bundle\.macOS\.frameworks must include "Sparkle\.framework"/);

    const oldMacDir = makeTempDir("plexus-target-old-macos-");
    writeTauriFixture(oldMacDir, {
      config: {
        productName: "Plexus",
        mainBinaryName: "plexus-desktop",
        version: "1.2.3",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
          macOS: {
            signingIdentity: "-",
            hardenedRuntime: true,
            entitlements: "entitlements.plist",
            minimumSystemVersion: "11.0",
            frameworks: ["Sparkle.framework"],
          },
        },
      },
    });
    expect(() =>
      validateTargetTauriConfig(readTauriConfig(oldMacDir), resolveDesktopTarget("mac", "arm64")),
    ).toThrow(/minimumSystemVersion must be at least 12\.0/);
  });

  it("fails when the entitlements file is missing or lacks the JIT entitlement", () => {
    const missingDir = makeTempDir("plexus-target-entitlements-missing-");
    writeTauriFixture(missingDir);
    rmSync(path.join(missingDir, "src-tauri", "entitlements.plist"));
    expect(() =>
      validateTargetTauriConfig(readTauriConfig(missingDir), resolveDesktopTarget("mac", "arm64")),
    ).toThrow(/does not exist/);

    const noJitDir = makeTempDir("plexus-target-entitlements-no-jit-");
    writeTauriFixture(noJitDir);
    writeFile(
      path.join(noJitDir, "src-tauri", "entitlements.plist"),
      '<?xml version="1.0"?><plist version="1.0"><dict></dict></plist>',
    );
    expect(() =>
      validateTargetTauriConfig(readTauriConfig(noJitDir), resolveDesktopTarget("mac", "arm64")),
    ).toThrow(/must include com\.apple\.security\.cs\.allow-jit/);
  });
});

describe("versions", () => {
  it("reads the desktop manifest version and Cargo [package] version", () => {
    const appDir = makeTempDir("plexus-version-");
    writeTauriFixture(appDir);
    expect(readDesktopPackageVersion(appDir)).toBe("1.2.3");
    expect(readCargoPackageVersion(path.join(appDir, "src-tauri"))).toBe("1.2.3");
  });

  it("accepts matching config, Cargo, and release versions", () => {
    const appDir = makeTempDir("plexus-version-match-");
    writeTauriFixture(appDir);
    expect(resolveBuildVersion(readTauriConfig(appDir), "1.2.3")).toBe("1.2.3");
  });

  it("fails on Cargo.toml version drift", () => {
    const appDir = makeTempDir("plexus-version-cargo-");
    writeTauriFixture(appDir, { cargoVersion: "1.2.2" });
    expect(() => resolveBuildVersion(readTauriConfig(appDir), "1.2.3")).toThrow(
      PackagingConfigError,
    );
    expect(() => resolveBuildVersion(readTauriConfig(appDir), "1.2.3")).toThrow(
      /Cargo\.toml is 1\.2\.2 but apps\/desktop\/package\.json is 1\.2\.3/,
    );
  });

  it("fails on literal tauri.conf.json version drift", () => {
    const appDir = makeTempDir("plexus-version-literal-");
    writeTauriFixture(appDir, {
      cargoVersion: "1.2.3",
      config: {
        productName: "Plexus",
        version: "1.2.2",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(() => resolveBuildVersion(readTauriConfig(appDir), "1.2.3")).toThrow(
      /tauri\.conf\.json resolves to 1\.2\.2/,
    );
  });

  it("fails when neither tauri.conf.json nor Cargo.toml provides a version", () => {
    const appDir = makeTempDir("plexus-version-none-");
    writeTauriFixture(appDir, {
      includeCargo: false,
      config: {
        productName: "Plexus",
        bundle: {
          active: true,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    expect(() => resolveBuildVersion(readTauriConfig(appDir), "1.2.3")).toThrow(
      /could not determine the Tauri app version/,
    );
  });
});

describe("buildTauriBuildArgs", () => {
  function argsFor(
    platform: "mac" | "win" | "linux",
    arch: "arm64" | "x64",
    options: {
      unpacked?: boolean;
      ci?: boolean;
      bundleActive?: boolean | null;
      passthrough?: string[];
    } = {},
  ): string[] {
    const appDir = makeTempDir("plexus-args-");
    writeTauriFixture(appDir, {
      config: {
        productName: "Plexus",
        version: "1.2.3",
        bundle: {
          active: options.bundleActive === undefined ? true : options.bundleActive,
          resources: { "resources/plexus": "plexus" },
          externalBin: ["binaries/node"],
        },
      },
    });
    return buildTauriBuildArgs({
      target: resolveDesktopTarget(platform, arch),
      config: readTauriConfig(appDir),
      unpacked: options.unpacked,
      ci: options.ci,
      passthrough: options.passthrough,
    });
  }

  it("builds mac app+dmg by default and app-only for --dir", () => {
    expect(argsFor("mac", "arm64")).toEqual([
      "build",
      "--target",
      "aarch64-apple-darwin",
      "--bundles",
      "app,dmg",
    ]);
    expect(argsFor("mac", "x64")).toEqual([
      "build",
      "--target",
      "x86_64-apple-darwin",
      "--bundles",
      "app,dmg",
    ]);
    expect(argsFor("mac", "arm64", { unpacked: true })).toEqual([
      "build",
      "--target",
      "aarch64-apple-darwin",
      "--bundles",
      "app",
    ]);
  });

  it("builds Windows NSIS and Linux AppImage+deb, using --no-bundle for --dir", () => {
    expect(argsFor("win", "x64")).toEqual([
      "build",
      "--target",
      "x86_64-pc-windows-msvc",
      "--bundles",
      "nsis",
    ]);
    expect(argsFor("win", "x64", { unpacked: true })).toEqual([
      "build",
      "--target",
      "x86_64-pc-windows-msvc",
      "--no-bundle",
    ]);
    expect(argsFor("linux", "x64")).toEqual([
      "build",
      "--target",
      "x86_64-unknown-linux-gnu",
      "--bundles",
      "appimage,deb",
    ]);
    expect(argsFor("linux", "x64", { unpacked: true })).toEqual([
      "build",
      "--target",
      "x86_64-unknown-linux-gnu",
      "--no-bundle",
    ]);
  });

  it("adds --ci when requested and forwards passthrough arguments", () => {
    expect(argsFor("mac", "arm64", { ci: true, passthrough: ["--verbose"] })).toEqual([
      "build",
      "--ci",
      "--target",
      "aarch64-apple-darwin",
      "--bundles",
      "app,dmg",
      "--verbose",
    ]);
  });

  it("forces bundle.active=true via --config when the config leaves it unset/false", () => {
    expect(argsFor("linux", "x64", { bundleActive: false })).toEqual([
      "build",
      "--target",
      "x86_64-unknown-linux-gnu",
      "--bundles",
      "appimage,deb",
      "--config",
      '{"bundle":{"active":true}}',
    ]);
    expect(argsFor("mac", "arm64", { bundleActive: null, unpacked: true })).toEqual([
      "build",
      "--target",
      "aarch64-apple-darwin",
      "--bundles",
      "app",
      "--config",
      '{"bundle":{"active":true}}',
    ]);
    // `--no-bundle` already wins for unpacked Windows/Linux builds.
    expect(argsFor("win", "x64", { bundleActive: false, unpacked: true })).toEqual([
      "build",
      "--target",
      "x86_64-pc-windows-msvc",
      "--no-bundle",
    ]);
  });
});

describe("signing environment handling", () => {
  it("strips blank Tauri signing values and leaves unrelated env untouched", () => {
    const sanitized = sanitizeTauriEnvironment({
      APPLE_CERTIFICATE: "  ",
      APPLE_SIGNING_IDENTITY: "",
      APPLE_ID: "dev@example.com",
      APPLE_PASSWORD: "",
      TAURI_SIGNING_PRIVATE_KEY: "",
      PATH: "/usr/bin",
      CI: "",
    });
    expect(sanitized.APPLE_CERTIFICATE).toBeUndefined();
    expect(sanitized.APPLE_SIGNING_IDENTITY).toBeUndefined();
    expect(sanitized.APPLE_PASSWORD).toBeUndefined();
    expect(sanitized.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();
    expect(sanitized.APPLE_ID).toBe("dev@example.com");
    expect(sanitized.PATH).toBe("/usr/bin");
    expect(sanitized.CI).toBe("");
  });

  it("describes ad-hoc signing and disabled notarization by default", () => {
    const appDir = makeTempDir("plexus-signing-");
    writeTauriFixture(appDir);
    const lines = describeTauriSigningEnvironment({}, readTauriConfig(appDir));
    expect(lines.join("\n")).toContain(
      'macOS signing: ad-hoc (bundle.macOS.signingIdentity = "-")',
    );
    expect(lines.join("\n")).toContain("macOS notarization: disabled");
    expect(lines.join("\n")).toContain("Windows signing: Tauri config only");
    expect(lines.join("\n")).not.toContain("warning:");
  });

  it("warns about Electron-only signing variables and partial Apple credentials", () => {
    const lines = describeTauriSigningEnvironment({
      CSC_LINK: "base64-cert",
      WIN_CSC_LINK: "base64-win-cert",
      APPLE_ID: "dev@example.com",
    });
    const text = lines.join("\n");
    expect(text).toContain(
      "warning: Electron signing variable(s) CSC_LINK, WIN_CSC_LINK are ignored by Tauri",
    );
    expect(text).toContain(
      "incomplete Apple ID notarization credentials: missing APPLE_PASSWORD, APPLE_TEAM_ID",
    );
  });

  it("reports Tauri signing and notarization configuration", () => {
    const applied = describeTauriSigningEnvironment({
      APPLE_SIGNING_IDENTITY: "Developer ID Application: Plexus",
      APPLE_ID: "dev@example.com",
      APPLE_PASSWORD: "app-password",
      APPLE_TEAM_ID: "TEAM123",
    });
    expect(applied.join("\n")).toContain(
      "macOS signing: configured via environment (APPLE_SIGNING_IDENTITY)",
    );
    expect(applied.join("\n")).toContain("macOS notarization: enabled (Apple ID)");

    const apiKey = describeTauriSigningEnvironment({
      APPLE_API_KEY: "KEYID",
      APPLE_API_KEY_PATH: "/tmp/AuthKey.p8",
      APPLE_API_ISSUER: "issuer",
    });
    expect(apiKey.join("\n")).toContain("macOS notarization: enabled (App Store Connect API key)");

    const partialApiKey = describeTauriSigningEnvironment({ APPLE_API_KEY: "KEYID" });
    expect(partialApiKey.join("\n")).toContain(
      "incomplete App Store Connect API key notarization credentials: missing APPLE_API_KEY_PATH, APPLE_API_ISSUER",
    );
  });
});

describe("path and CLI helpers", () => {
  it("derives the Tauri target/release and release directories", () => {
    const appDir = makeTempDir("plexus-paths-");
    const target = resolveDesktopTarget("mac", "arm64");
    expect(resolveTauriTargetReleaseDir(appDir, target)).toBe(
      path.join(appDir, "src-tauri", "target", "aarch64-apple-darwin", "release"),
    );
    expect(resolveReleaseDir(appDir)).toBe(path.join(appDir, "release"));
  });

  it("fails clearly when the Tauri CLI is not installed", () => {
    const appDir = makeTempDir("plexus-no-cli-");
    writeTauriFixture(appDir);
    expect(() => resolveTauriCliPath(appDir)).toThrow(PackagingConfigError);
    expect(() => resolveTauriCliPath(appDir)).toThrow(
      /Tauri CLI \(@tauri-apps\/cli\) is not installed/,
    );
  });
});
