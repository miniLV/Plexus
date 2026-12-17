import { describe, expect, it } from "vitest";
import {
  PackagingConfigError,
  canReuseLocalElectronDist,
  createBuilderConfig,
  resolveSigningPlan,
  sanitizeBuilderEnvironment,
} from "../src/packaging.js";

const MAC_SIGNING = { CSC_LINK: "base64-cert", CSC_KEY_PASSWORD: "cert-password" };
const APPLE_ID_CREDS = {
  APPLE_ID: "dev@example.com",
  APPLE_APP_SPECIFIC_PASSWORD: "app-specific-password",
  APPLE_TEAM_ID: "TEAM123456",
};
const APPLE_API_KEY_CREDS = {
  APPLE_API_KEY: "/tmp/AuthKey_KEYID.p8",
  APPLE_API_KEY_ID: "KEYID12345",
  APPLE_API_ISSUER: "11111111-2222-3333-4444-555555555555",
};

describe("resolveSigningPlan", () => {
  it("ad-hoc signs local and CI builds when no signing secrets are configured", () => {
    const plan = resolveSigningPlan({});
    expect(plan.macSigning).toBe("ad-hoc");
    expect(plan.macNotarization).toBe(false);
    expect(plan.macNotarizationMethod).toBeNull();
    expect(plan.windowsSigning).toBe(false);

    expect(resolveSigningPlan({ CI: "true" }).macSigning).toBe("ad-hoc");
    expect(resolveSigningPlan({ GITHUB_ACTIONS: "true" }).macSigning).toBe("ad-hoc");
  });

  it("treats empty or whitespace environment values as unset", () => {
    const plan = resolveSigningPlan({
      CI: "",
      CSC_LINK: "  ",
      CSC_KEY_PASSWORD: "",
      APPLE_ID: " ",
      WIN_CSC_LINK: "",
    });
    expect(plan.macSigning).toBe("ad-hoc");
    expect(plan.macNotarization).toBe(false);
    expect(plan.windowsSigning).toBe(false);
  });

  it("signs with Developer ID and notarizes with Apple ID credentials", () => {
    const plan = resolveSigningPlan({ ...MAC_SIGNING, ...APPLE_ID_CREDS });
    expect(plan.macSigning).toBe("signed");
    expect(plan.macNotarization).toBe(true);
    expect(plan.macNotarizationMethod).toBe("apple-id");
  });

  it("supports App Store Connect API key notarization", () => {
    const plan = resolveSigningPlan({ ...MAC_SIGNING, ...APPLE_API_KEY_CREDS });
    expect(plan.macNotarization).toBe(true);
    expect(plan.macNotarizationMethod).toBe("api-key");
  });

  it("supports a stored keychain profile for notarization", () => {
    const plan = resolveSigningPlan({
      ...MAC_SIGNING,
      APPLE_KEYCHAIN_PROFILE: "plexus-notary",
    });
    expect(plan.macNotarization).toBe(true);
    expect(plan.macNotarizationMethod).toBe("keychain-profile");
  });

  it("supports CSC_NAME and explicit keychain auto-discovery for signing", () => {
    expect(resolveSigningPlan({ CSC_NAME: "Developer ID Application: Plexus" }).macSigning).toBe(
      "signed",
    );
    expect(resolveSigningPlan({ CSC_IDENTITY_AUTO_DISCOVERY: "true" }).macSigning).toBe("signed");
  });

  it("skips signing when auto-discovery is explicitly disabled", () => {
    expect(resolveSigningPlan({ CSC_IDENTITY_AUTO_DISCOVERY: "false" }).macSigning).toBe("none");
    expect(
      resolveSigningPlan({ CSC_IDENTITY_AUTO_DISCOVERY: "false", CI: "true" }).macSigning,
    ).toBe("none");
  });

  it("fails on incomplete Apple ID notarization credentials", () => {
    expect(() => resolveSigningPlan({ ...MAC_SIGNING, APPLE_ID: "dev@example.com" })).toThrow(
      PackagingConfigError,
    );
    expect(() => resolveSigningPlan({ ...MAC_SIGNING, APPLE_ID: "dev@example.com" })).toThrow(
      /APPLE_APP_SPECIFIC_PASSWORD[\s\S]*APPLE_TEAM_ID|APPLE_TEAM_ID[\s\S]*APPLE_APP_SPECIFIC_PASSWORD/,
    );
    expect(() =>
      resolveSigningPlan({
        ...MAC_SIGNING,
        APPLE_ID: "dev@example.com",
        APPLE_APP_SPECIFIC_PASSWORD: "pw",
      }),
    ).toThrow(/APPLE_TEAM_ID/);
  });

  it("fails on incomplete App Store Connect API key credentials", () => {
    expect(() => resolveSigningPlan({ ...MAC_SIGNING, APPLE_API_KEY: "/tmp/key.p8" })).toThrow(
      /APPLE_API_KEY_ID[\s\S]*APPLE_API_ISSUER|APPLE_API_ISSUER[\s\S]*APPLE_API_KEY_ID/,
    );
  });

  it("fails when APPLE_KEYCHAIN is set without APPLE_KEYCHAIN_PROFILE", () => {
    expect(() => resolveSigningPlan({ ...MAC_SIGNING, APPLE_KEYCHAIN: "login.keychain" })).toThrow(
      /APPLE_KEYCHAIN_PROFILE/,
    );
  });

  it("fails when notarization credentials are present on CI without macOS signing", () => {
    expect(() => resolveSigningPlan({ CI: "true", ...APPLE_ID_CREDS })).toThrow(
      /notariz[\s\S]*sign|sign[\s\S]*notariz/i,
    );
  });

  it("fails when notarization credentials are present on an ad-hoc local build", () => {
    expect(() => resolveSigningPlan({ ...APPLE_ID_CREDS })).toThrow(PackagingConfigError);
  });

  it("warns when macOS signing is configured without notarization credentials", () => {
    const plan = resolveSigningPlan(MAC_SIGNING);
    expect(plan.macSigning).toBe("signed");
    expect(plan.macNotarization).toBe(false);
    expect(plan.warnings.join("\n")).toMatch(/signed but not notarized/i);
  });

  it("detects Windows signing from WIN_CSC_LINK or CSC_LINK", () => {
    expect(resolveSigningPlan({ WIN_CSC_LINK: "win-cert" }).windowsSigning).toBe(true);
    expect(resolveSigningPlan({ CSC_LINK: "cert" }).windowsSigning).toBe(true);
    expect(resolveSigningPlan({}).windowsSigning).toBe(false);
  });

  it("warns when a signing password is configured without a certificate", () => {
    const windows = resolveSigningPlan({ WIN_CSC_KEY_PASSWORD: "pw" });
    expect(windows.windowsSigning).toBe(false);
    expect(windows.warnings.join("\n")).toMatch(/WIN_CSC_KEY_PASSWORD[\s\S]*WIN_CSC_LINK/);

    const mac = resolveSigningPlan({ CSC_KEY_PASSWORD: "pw" });
    expect(mac.warnings.join("\n")).toMatch(/CSC_KEY_PASSWORD[\s\S]*CSC_LINK/);
  });
});

describe("sanitizeBuilderEnvironment", () => {
  it("removes empty signing values that electron-builder would read as credentials", () => {
    const env = sanitizeBuilderEnvironment({
      CSC_LINK: "",
      CSC_KEY_PASSWORD: "   ",
      CSC_NAME: "",
      CSC_KEYCHAIN: "",
      CSC_IDENTITY_AUTO_DISCOVERY: "",
      APPLE_ID: "",
      APPLE_APP_SPECIFIC_PASSWORD: " ",
      APPLE_TEAM_ID: "",
      APPLE_API_KEY: "",
      APPLE_API_KEY_ID: "",
      APPLE_API_ISSUER: "",
      APPLE_KEYCHAIN_PROFILE: "",
      APPLE_KEYCHAIN: "",
      WIN_CSC_LINK: "",
      WIN_CSC_KEY_PASSWORD: "",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("keeps configured signing credentials and unrelated variables", () => {
    const env = sanitizeBuilderEnvironment({
      CSC_LINK: "base64-cert",
      CSC_KEY_PASSWORD: "cert-password",
      CSC_NAME: "Developer ID Application: Plexus",
      APPLE_ID: "dev@example.com",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({
      CSC_LINK: "base64-cert",
      CSC_KEY_PASSWORD: "cert-password",
      CSC_NAME: "Developer ID Application: Plexus",
      APPLE_ID: "dev@example.com",
      PATH: "/usr/bin",
    });
  });
});

describe("createBuilderConfig", () => {
  it("configures self-contained, multi-platform unsigned builds", () => {
    const config = createBuilderConfig({});
    expect(config.appId).toBe("com.minilv.plexus");
    expect(config.productName).toBe("Plexus");
    expect(config.directories).toMatchObject({ output: "release", buildResources: "build" });
    expect(config.npmRebuild).toBe(false);

    expect(config.files).toEqual(["dist/**/*", "package.json", "!node_modules/**"]);
    expect(config.extraResources).toEqual([
      { from: "assets", to: "assets" },
      { from: ".packaging/resources", to: "." },
    ]);

    expect(config.mac).toMatchObject({
      target: ["dmg", "zip"],
      identity: "-",
      hardenedRuntime: false,
      notarize: false,
      artifactName: "Plexus-${version}-mac-${arch}.${ext}",
    });
    expect(config.win).toMatchObject({
      target: ["nsis"],
      signExecutable: false,
      artifactName: "Plexus-${version}-win-${arch}.${ext}",
    });
    expect(config.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      shortcutName: "Plexus",
      artifactName: "Plexus-${version}-win-${arch}-setup.${ext}",
    });
    expect(config.linux).toMatchObject({
      target: ["AppImage", "deb"],
      category: "Development",
      executableName: "plexus",
      syncDesktopName: true,
      icon: "icons",
      artifactName: "Plexus-${version}-linux-${arch}.${ext}",
    });
    expect(config.linux?.maintainer).toMatch(/<[^>]+@[^>]+>$/);
  });

  it("falls back to ad-hoc signing without secrets and opts out only when asked", () => {
    const adHoc = createBuilderConfig({ CI: "true" });
    expect(adHoc.mac?.identity).toBe("-");
    expect(adHoc.mac?.hardenedRuntime).toBe(false);
    expect(adHoc.mac?.notarize).toBe(false);
    expect(adHoc.win?.signExecutable).toBe(false);

    const disabled = createBuilderConfig({ CI: "true", CSC_IDENTITY_AUTO_DISCOVERY: "false" });
    expect(disabled.mac?.identity).toBeNull();
    expect(disabled.mac?.notarize).toBe(false);
  });

  it("enables Developer ID signing and notarization when credentials are present", () => {
    const config = createBuilderConfig({ ...MAC_SIGNING, ...APPLE_ID_CREDS, WIN_CSC_LINK: "win" });
    expect(config.mac?.identity).toBeUndefined();
    expect(config.mac?.hardenedRuntime).toBe(true);
    expect(config.mac?.notarize).toBe(true);
    expect(config.win?.signExecutable).toBe(true);
  });

  it("passes through custom staging/output paths and the local Electron dist", () => {
    const config = createBuilderConfig(
      {},
      {
        electronDist: "../../node_modules/electron/dist",
        runtimeSourceDir: "tmp/resources",
        releaseDir: "out",
      },
    );
    expect(config.electronDist).toBe("../../node_modules/electron/dist");
    expect(config.directories).toMatchObject({ output: "out", buildResources: "build" });
    expect(config.extraResources).toContainEqual({ from: "tmp/resources", to: "." });
  });
});

describe("canReuseLocalElectronDist", () => {
  const base = {
    platform: "darwin" as NodeJS.Platform,
    arch: "arm64",
    expectedVersion: "39.8.10",
    localVersion: "39.8.10",
    exists: true,
  };

  it("reuses the installed Electron for a native host build", () => {
    expect(canReuseLocalElectronDist({ ...base, args: [] })).toBe(true);
    expect(canReuseLocalElectronDist({ ...base, args: ["--mac", "--arm64"] })).toBe(true);
    expect(canReuseLocalElectronDist({ ...base, args: ["--dir", "--arm64"] })).toBe(true);
  });

  it("does not reuse the host Electron for cross-arch or cross-platform builds", () => {
    expect(canReuseLocalElectronDist({ ...base, args: ["--mac", "--x64"] })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: ["--mac", "--arm64", "--x64"] })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: ["--linux", "--arm64"] })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: ["--win", "--arm64"] })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: ["--mac", "--win"] })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: ["--universal"] })).toBe(false);
  });

  it("matches Windows and Linux builds on their native runners", () => {
    expect(
      canReuseLocalElectronDist({
        ...base,
        platform: "win32",
        arch: "x64",
        args: ["--win", "--x64"],
      }),
    ).toBe(true);
    expect(
      canReuseLocalElectronDist({
        ...base,
        platform: "linux",
        arch: "x64",
        args: ["--linux", "--x64"],
      }),
    ).toBe(true);
  });

  it("requires a matching local Electron version", () => {
    expect(canReuseLocalElectronDist({ ...base, args: [], localVersion: "39.8.9" })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: [], localVersion: null })).toBe(false);
    expect(canReuseLocalElectronDist({ ...base, args: [], exists: false })).toBe(false);
  });
});
