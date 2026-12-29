import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SPARKLE_FEED_BASE_URL,
  SPARKLE_INFO_PLIST_PATH,
  SPARKLE_PRIVATE_KEY_ENV,
  SPARKLE_PUBLIC_KEY_ENV,
  SPARKLE_VERSION,
  SparkleSetupError,
  buildSparkleAppcastArgs,
  deriveSparklePublicKey,
  ensureSparkleFramework,
  prepareSparkleInfoPlist,
  renderSparkleInfoPlist,
  resolveSparkleDistribution,
  resolveSparklePublicKey,
  sparkleAppcastFileName,
  sparkleFeedUrl,
  validateSparkleAppcast,
  validateSparklePrivateKey,
} from "../src/sparkle.js";
import { cleanupTempDirs, makeTempDir, writeFile } from "./helpers.js";

function makeTestKeyPair(): { seed: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privateJwk = privateKey.export({ format: "jwk" });
  const publicJwk = publicKey.export({ format: "jwk" });
  if (!privateJwk.d || !publicJwk.x) {
    throw new Error("test Ed25519 key pair did not export raw key material");
  }
  return {
    seed: Buffer.from(privateJwk.d, "base64url").toString("base64"),
    publicKey: Buffer.from(publicJwk.x, "base64url").toString("base64"),
  };
}

const TEST_KEY_PAIR = makeTestKeyPair();

afterEach(cleanupTempDirs);

function checksum(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}

function makeSparkleArchiveDistribution(version = "1.2.3") {
  const contents = `fake-sparkle-${version}`;
  return {
    contents,
    distribution: {
      version,
      archiveName: `Sparkle-${version}.tar.xz`,
      archiveUrl: `https://example.test/Sparkle-${version}.tar.xz`,
      archiveSha256: checksum(contents),
    },
  };
}

function fakeSparkleDownload(contents: string, calls: string[] = []) {
  return async (options: { url: string; destination: string }): Promise<void> => {
    calls.push(options.url);
    mkdirSync(path.dirname(options.destination), { recursive: true });
    writeFileSync(options.destination, contents);
  };
}

function fakeSparkleExtract(calls: string[] = []) {
  return (options: { archivePath: string; destinationDir: string }): void => {
    calls.push(options.archivePath);
    const framework = path.join(options.destinationDir, "Sparkle.framework");
    writeFile(path.join(framework, "Versions", "Current", "Sparkle"), "framework");
    writeFile(path.join(options.destinationDir, "bin", "generate_appcast"), "tool");
    writeFile(path.join(options.destinationDir, "bin", "sign_update"), "tool");
  };
}

describe("Sparkle release metadata", () => {
  it("pins the framework and tooling release", () => {
    const distribution = resolveSparkleDistribution();
    expect(distribution.version).toBe(SPARKLE_VERSION);
    expect(distribution.archiveName).toBe(`Sparkle-${SPARKLE_VERSION}.tar.xz`);
    expect(distribution.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(distribution.archiveUrl).toContain(`/releases/download/${SPARKLE_VERSION}/`);
  });

  it("uses separate stable feed names for arm64 and x64", () => {
    expect(sparkleAppcastFileName("arm64")).toBe("appcast-arm64.xml");
    expect(sparkleAppcastFileName("x64")).toBe("appcast-x64.xml");
    expect(sparkleFeedUrl("arm64")).toBe(`${DEFAULT_SPARKLE_FEED_BASE_URL}/appcast-arm64.xml`);
    expect(sparkleFeedUrl("x64", "https://updates.example.test/plexus/")).toBe(
      "https://updates.example.test/plexus/appcast-x64.xml",
    );
    expect(() => sparkleFeedUrl("x64", " ")).toThrow(SparkleSetupError);
    expect(() => sparkleFeedUrl("x64", "http://updates.example.test/")).toThrow(/HTTPS/);
  });

  it("rejects Sparkle versions that are not X.Y.Z", () => {
    expect(() => resolveSparkleDistribution("2.11.1-beta")).toThrow(/X\.Y\.Z/);
    expect(() => resolveSparkleDistribution("v2.11.1")).toThrow(/X\.Y\.Z/);
  });
});

describe("Sparkle Ed25519 keys", () => {
  it("derives the matching public key from Sparkle's private seed format", () => {
    expect(deriveSparklePublicKey(TEST_KEY_PAIR.seed)).toBe(TEST_KEY_PAIR.publicKey);
    expect(validateSparklePrivateKey(`  ${TEST_KEY_PAIR.seed}\n`)).toBe(TEST_KEY_PAIR.seed);
  });

  it("rejects malformed keys", () => {
    expect(() => validateSparklePrivateKey("not-a-key")).toThrow(/base64-encoded 32-byte/);
    expect(() => validateSparklePrivateKey(`${"A".repeat(40)}`)).toThrow(/base64-encoded 32-byte/);
  });

  it("resolves the public key from either secret and rejects mismatches", () => {
    expect(resolveSparklePublicKey({ [SPARKLE_PUBLIC_KEY_ENV]: TEST_KEY_PAIR.publicKey })).toBe(
      TEST_KEY_PAIR.publicKey,
    );
    expect(resolveSparklePublicKey({ [SPARKLE_PRIVATE_KEY_ENV]: TEST_KEY_PAIR.seed })).toBe(
      TEST_KEY_PAIR.publicKey,
    );
    expect(
      resolveSparklePublicKey({
        [SPARKLE_PRIVATE_KEY_ENV]: TEST_KEY_PAIR.seed,
        [SPARKLE_PUBLIC_KEY_ENV]: TEST_KEY_PAIR.publicKey,
      }),
    ).toBe(TEST_KEY_PAIR.publicKey);
    expect(() =>
      resolveSparklePublicKey({
        [SPARKLE_PRIVATE_KEY_ENV]: TEST_KEY_PAIR.seed,
        [SPARKLE_PUBLIC_KEY_ENV]: `${"A".repeat(43)}=`,
      }),
    ).toThrow(/does not match/);
    expect(() => resolveSparklePublicKey({})).toThrow(/SPARKLE_PRIVATE_KEY/);
  });
});

describe("Sparkle Info.plist", () => {
  it("enables signed, user-initiated updates and disables automatic checks", () => {
    const plist = renderSparkleInfoPlist({
      publicKey: TEST_KEY_PAIR.publicKey,
      feedUrl: "https://updates.example.test/appcast-arm64.xml?channel=stable&arch=arm64",
    });
    expect(plist).toContain("<key>SUFeedURL</key>");
    expect(plist).toContain(
      "<string>https://updates.example.test/appcast-arm64.xml?channel=stable&amp;arch=arm64</string>",
    );
    expect(plist).toContain("<key>SUPublicEDKey</key>");
    expect(plist).toContain(`<string>${TEST_KEY_PAIR.publicKey}</string>`);
    expect(plist).toMatch(/<key>SUEnableAutomaticChecks<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>SUAutomaticallyUpdate<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>SUAllowsAutomaticUpdates<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>SUVerifyUpdateBeforeExtraction<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>SURequireSignedFeed<\/key>\s*<true\/>/);
  });

  it("writes the file Tauri auto-merges for each architecture", () => {
    const appDir = makeTempDir("plexus-sparkle-info-");
    const prepared = prepareSparkleInfoPlist({
      appDir,
      arch: "x64",
      env: {
        [SPARKLE_PRIVATE_KEY_ENV]: TEST_KEY_PAIR.seed,
        SPARKLE_FEED_BASE_URL: "https://updates.example.test/releases/latest/download/",
      },
    });
    const filePath = path.join(appDir, ...SPARKLE_INFO_PLIST_PATH.split("/"));
    expect(prepared.infoPlistPath).toBe(filePath);
    expect(prepared.feedUrl).toBe(
      "https://updates.example.test/releases/latest/download/appcast-x64.xml",
    );
    expect(prepared.publicKey).toBe(TEST_KEY_PAIR.publicKey);
    expect(readFileSync(filePath, "utf8")).toContain(prepared.feedUrl);
  });
});

describe("ensureSparkleFramework", () => {
  it("downloads, verifies, caches, and stages the framework and tools", async () => {
    const appDir = makeTempDir("plexus-sparkle-");
    const { contents, distribution } = makeSparkleArchiveDistribution();
    const downloads: string[] = [];
    const extracts: string[] = [];
    const logs: string[] = [];

    const result = await ensureSparkleFramework({
      appDir,
      distribution,
      download: fakeSparkleDownload(contents, downloads),
      extract: fakeSparkleExtract(extracts),
      log: (message) => logs.push(message),
    });
    const frameworkPath = path.join(appDir, "src-tauri", "Sparkle.framework");
    const toolsDir = path.join(appDir, ".cache", "sparkle", "1.2.3", "bin");

    expect(result.downloaded).toBe(true);
    expect(result.frameworkPath).toBe(frameworkPath);
    expect(result.toolsDir).toBe(toolsDir);
    expect(downloads).toEqual([distribution.archiveUrl]);
    expect(extracts).toHaveLength(1);
    expect(existsSync(path.join(frameworkPath, "Versions", "Current", "Sparkle"))).toBe(true);
    expect(existsSync(path.join(toolsDir, "generate_appcast"))).toBe(true);
    expect(existsSync(path.join(toolsDir, "sign_update"))).toBe(true);
    expect(logs.join("\n")).toContain("staged Sparkle 1.2.3 framework");

    const secondDownloads: string[] = [];
    const secondExtracts: string[] = [];
    const second = await ensureSparkleFramework({
      appDir,
      distribution,
      download: fakeSparkleDownload(contents, secondDownloads),
      extract: fakeSparkleExtract(secondExtracts),
    });
    expect(second.downloaded).toBe(false);
    expect(secondDownloads).toHaveLength(0);
    expect(secondExtracts).toHaveLength(0);
  });

  it("rejects a downloaded archive that does not match the pinned checksum", async () => {
    const appDir = makeTempDir("plexus-sparkle-bad-checksum-");
    const { distribution } = makeSparkleArchiveDistribution();

    await expect(
      ensureSparkleFramework({
        appDir,
        distribution,
        download: fakeSparkleDownload("tampered"),
        extract: fakeSparkleExtract(),
      }),
    ).rejects.toThrow(/checksum mismatch/i);
    expect(existsSync(path.join(appDir, "src-tauri", "Sparkle.framework"))).toBe(false);
  });

  it("fails when the archive lacks the expected framework or tools", async () => {
    const appDir = makeTempDir("plexus-sparkle-incomplete-");
    const { contents, distribution } = makeSparkleArchiveDistribution();
    await expect(
      ensureSparkleFramework({
        appDir,
        distribution,
        download: fakeSparkleDownload(contents),
        extract: ({ destinationDir }) => {
          mkdirSync(path.join(destinationDir, "Sparkle.framework"), { recursive: true });
        },
      }),
    ).rejects.toThrow(/does not contain Sparkle\.framework/);
  });

  it("requires a pinned checksum before downloading an arbitrary version", async () => {
    const appDir = makeTempDir("plexus-sparkle-unpinned-");
    const { distribution } = makeSparkleArchiveDistribution("9.9.9");
    await expect(
      ensureSparkleFramework({
        appDir,
        distribution: { ...distribution, archiveSha256: "" },
        download: fakeSparkleDownload("whatever"),
        extract: fakeSparkleExtract(),
      }),
    ).rejects.toThrow(/No pinned SHA-256/);
  });
});

describe("Sparkle appcast generation", () => {
  it("passes the private key through stdin instead of argv", () => {
    const args = buildSparkleAppcastArgs({
      archivesDir: "/tmp/upload",
      outputPath: "/tmp/appcast-arm64.xml",
      downloadUrlPrefix: "https://example.test/releases/download/v1.2.3",
      link: "https://example.test/releases/tag/v1.2.3",
    });
    expect(args).toContain("--ed-key-file");
    expect(args[args.indexOf("--ed-key-file") + 1]).toBe("-");
    expect(args[args.indexOf("--download-url-prefix") + 1]).toBe(
      "https://example.test/releases/download/v1.2.3/",
    );
    expect(args).toContain("--link");
    expect(args).toContain(path.resolve("/tmp/appcast-arm64.xml"));
    expect(args.join(" ")).not.toContain(TEST_KEY_PAIR.seed);
  });

  it("accepts a signed feed for the expected version and architecture", () => {
    const xml = `<rss><channel><item><sparkle:version>1.2.3</sparkle:version><enclosure url="https://example.test/Plexus-1.2.3-mac-arm64.zip" sparkle:edSignature="signed"/></item></channel></rss>`;
    expect(() =>
      validateSparkleAppcast(xml, { version: "1.2.3", arch: "arm64", requireSignedFeed: true }),
    ).toThrow(/signed feed/);
    expect(() =>
      validateSparkleAppcast(`${xml}<!-- sparkle-signatures:\nedSignature: c2lnbmVk\n-->`, {
        version: "1.2.3",
        arch: "arm64",
        requireSignedFeed: true,
      }),
    ).not.toThrow();
    expect(() => validateSparkleAppcast(xml, { version: "1.2.3", arch: "x64" })).toThrow(
      /x64 update archive/,
    );
    expect(() =>
      validateSparkleAppcast(xml.replace(' sparkle:edSignature="signed"', ""), {
        version: "1.2.3",
        arch: "arm64",
      }),
    ).toThrow(/signed enclosure/);
    expect(() =>
      validateSparkleAppcast(xml.replace("1.2.3", "1.2.4"), { version: "1.2.3", arch: "arm64" }),
    ).toThrow(/release version/);
  });
});
