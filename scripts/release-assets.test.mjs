import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  CHECKSUMS_FILE_NAME,
  ReleaseAssetError,
  assertExactNames,
  assertReleaseAssets,
  checkPlatformArtifacts,
  expectedDesktopArtifacts,
  expectedPlatformArtifacts,
  expectedReleaseAssets,
  formatChecksums,
  missingNames,
  parseChecksums,
  prepareReleaseArtifacts,
  sha256File,
  unexpectedNames,
  verifyReleaseChecksums,
} from "./release-assets.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = resolve(ROOT, "scripts", "release-assets.mjs");

// Independently known SHA-256 digests (shasum -a 256).
const SHA_HELLO = "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03"; // "hello\n"
const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"; // "abc"
const VERSION = "0.0.20";

// Expected release artifacts for VERSION, written independently of the implementation.
const EXPECTED_ARTIFACTS = [
  "Plexus-0.0.20-mac-arm64.dmg",
  "Plexus-0.0.20-mac-arm64.zip",
  "appcast-arm64.xml",
  "Plexus-0.0.20-mac-x64.dmg",
  "Plexus-0.0.20-mac-x64.zip",
  "appcast-x64.xml",
  "Plexus-0.0.20-win-x64-setup.exe",
  "Plexus-0.0.20-linux-x86_64.AppImage",
  "Plexus-0.0.20-linux-amd64.deb",
];

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "plexus-release-assets-"));
  tempDirs.push(dir);
  return dir;
}

/** Create a release directory with all 9 expected artifacts. */
function makeReleaseDir(contents = {}) {
  const dir = makeTempDir();
  for (const [index, file] of EXPECTED_ARTIFACTS.entries()) {
    writeFileSync(join(dir, file), contents[file] ?? (index === 0 ? "hello\n" : "abc"));
  }
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("expectedDesktopArtifacts", () => {
  it("lists the 9 desktop/update release artifacts in deterministic order", () => {
    expect(expectedDesktopArtifacts(VERSION)).toEqual(EXPECTED_ARTIFACTS);
  });

  it("rejects versions that are not X.Y.Z", () => {
    expect(() => expectedDesktopArtifacts("v0.0.20")).toThrow(/X\.Y\.Z|version/i);
    expect(() => expectedDesktopArtifacts("0.0")).toThrow(/X\.Y\.Z|version/i);
    expect(() => expectedDesktopArtifacts("0.0.20-beta.1")).toThrow(/X\.Y\.Z|version/i);
    expect(() => expectedDesktopArtifacts("")).toThrow(/X\.Y\.Z|version/i);
  });
});

describe("expectedPlatformArtifacts", () => {
  it("returns macOS dmg + zip + architecture appcast for each arch", () => {
    expect(expectedPlatformArtifacts(VERSION, "mac", "arm64")).toEqual([
      "Plexus-0.0.20-mac-arm64.dmg",
      "Plexus-0.0.20-mac-arm64.zip",
      "appcast-arm64.xml",
    ]);
    expect(expectedPlatformArtifacts(VERSION, "mac", "x64")).toEqual([
      "Plexus-0.0.20-mac-x64.dmg",
      "Plexus-0.0.20-mac-x64.zip",
      "appcast-x64.xml",
    ]);
  });

  it("returns the Windows NSIS installer and Linux AppImage + deb", () => {
    expect(expectedPlatformArtifacts(VERSION, "win", "x64")).toEqual([
      "Plexus-0.0.20-win-x64-setup.exe",
    ]);
    expect(expectedPlatformArtifacts(VERSION, "linux", "x64")).toEqual([
      "Plexus-0.0.20-linux-x86_64.AppImage",
      "Plexus-0.0.20-linux-amd64.deb",
    ]);
  });

  it("rejects unsupported platform/arch combinations", () => {
    expect(() => expectedPlatformArtifacts(VERSION, "win", "arm64")).toThrow(/win|arm64/i);
    expect(() => expectedPlatformArtifacts(VERSION, "linux", "arm64")).toThrow(/linux|arm64/i);
    expect(() => expectedPlatformArtifacts(VERSION, "darwin", "arm64")).toThrow(/platform/i);
  });
});

describe("expectedReleaseAssets", () => {
  it("adds SHA256SUMS.txt to the desktop artifacts", () => {
    expect(expectedReleaseAssets(VERSION)).toEqual([...EXPECTED_ARTIFACTS, CHECKSUMS_FILE_NAME]);
  });
});

describe("name set assertions", () => {
  it("reports missing and unexpected names independently", () => {
    expect(missingNames(["a", "b", "c"], ["b", "a"])).toEqual(["c"]);
    expect(unexpectedNames(["a", "b"], ["b", "a", "c"])).toEqual(["c"]);
  });

  it("accepts an exact set regardless of order", () => {
    expect(() => assertExactNames(["b", "a"], ["a", "b"], { label: "files" })).not.toThrow();
  });

  it("fails with missing and unexpected names in the error", () => {
    expect(() => assertExactNames(["a", "x"], ["a", "b"], { label: "desktop artifacts" })).toThrow(
      ReleaseAssetError,
    );
    expect(() => assertExactNames(["a", "x"], ["a", "b"], { label: "desktop artifacts" })).toThrow(
      /missing: b[\s\S]*unexpected: x/,
    );
    expect(() => assertExactNames(["a"], ["a", "b"])).toThrow(/missing: b/);
    expect(() => assertExactNames(["a", "b"], ["a"])).toThrow(/unexpected: b/);
  });

  it("asserts the GitHub release asset list exactly", () => {
    const assets = [
      "Plexus-0.0.20-linux-amd64.deb",
      "Plexus-0.0.20-mac-arm64.dmg",
      "Plexus-0.0.20-mac-arm64.zip",
      "appcast-arm64.xml",
      "Plexus-0.0.20-mac-x64.dmg",
      "Plexus-0.0.20-mac-x64.zip",
      "appcast-x64.xml",
      "Plexus-0.0.20-win-x64-setup.exe",
      "Plexus-0.0.20-linux-x86_64.AppImage",
      "SHA256SUMS.txt",
    ];
    expect(assertReleaseAssets(VERSION, assets)).toHaveLength(10);
    expect(() =>
      assertReleaseAssets(
        VERSION,
        assets.filter((name) => name !== "SHA256SUMS.txt"),
      ),
    ).toThrow(/SHA256SUMS\.txt/);
    expect(() => assertReleaseAssets(VERSION, [...assets, "stale-0.0.19.dmg"])).toThrow(
      /unexpected: stale-0\.0\.19\.dmg/,
    );
    expect(() => assertReleaseAssets(VERSION, [])).toThrow(/missing:/);
  });
});

describe("checksum manifest format", () => {
  it("formats deterministic sha256sum-compatible lines", () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    expect(
      formatChecksums([
        { file: "Plexus-0.0.20-mac-arm64.dmg", hash: hashA },
        { file: "Plexus-0.0.20-linux-amd64.deb", hash: hashB },
      ]),
    ).toBe(`${hashA}  Plexus-0.0.20-mac-arm64.dmg\n${hashB}  Plexus-0.0.20-linux-amd64.deb\n`);
  });

  it("round-trips and accepts binary-mode markers", () => {
    const hash = "c".repeat(64);
    expect(parseChecksums(`${hash}  a.bin\n`)).toEqual([{ file: "a.bin", hash }]);
    expect(parseChecksums(`${hash} *a.bin\n`)).toEqual([{ file: "a.bin", hash }]);
    expect(parseChecksums(`${hash}  a.bin\r\n`)).toEqual([{ file: "a.bin", hash }]);
  });

  it("rejects malformed, duplicate, and unsafe entries", () => {
    expect(() => parseChecksums("")).toThrow(/empty|no checksum/i);
    expect(() => parseChecksums("not-a-checksum-line\n")).toThrow(/invalid checksum line/i);
    expect(() => parseChecksums(`${"a".repeat(63)}  a.bin\n`)).toThrow(/invalid checksum line/i);
    expect(() => parseChecksums(`${"g".repeat(64)}  a.bin\n`)).toThrow(/invalid checksum line/i);
    expect(() => parseChecksums(`${"a".repeat(64)}  a.bin\n${"b".repeat(64)}  a.bin\n`)).toThrow(
      /duplicate/i,
    );
    expect(() => parseChecksums(`${"a".repeat(64)}  ../escape\n`)).toThrow(/invalid|path|name/i);
    expect(() => parseChecksums(`${"a".repeat(64)}  nested/a.bin\n`)).toThrow(/invalid|path|name/i);
    expect(() => parseChecksums(`${"a".repeat(64)}  /abs/a.bin\n`)).toThrow(/invalid|path|name/i);
    expect(() => formatChecksums([{ file: "a.bin", hash: "xyz" }])).toThrow(/hash/i);
  });
});

describe("sha256File", () => {
  it("hashes file bytes to a known digest", async () => {
    const dir = makeTempDir();
    const file = join(dir, "hello.txt");
    writeFileSync(file, "hello\n");
    await expect(sha256File(file)).resolves.toBe(SHA_HELLO);
  });

  it("rejects when the file does not exist", async () => {
    await expect(sha256File(join(makeTempDir(), "missing.bin"))).rejects.toThrow();
  });
});

describe("prepareReleaseArtifacts + verifyReleaseChecksums", () => {
  it("generates and verifies a deterministic SHA256SUMS.txt", async () => {
    const dir = makeReleaseDir();
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);

    const entries = await prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath });
    expect(entries.map((entry) => entry.file)).toEqual(EXPECTED_ARTIFACTS);
    expect(entries[0].hash).toBe(SHA_HELLO);
    expect(entries[1].hash).toBe(SHA_ABC);

    expect(readFileSync(checksumsPath, "utf8")).toBe(
      [
        `${SHA_HELLO}  Plexus-0.0.20-mac-arm64.dmg`,
        `${SHA_ABC}  Plexus-0.0.20-mac-arm64.zip`,
        `${SHA_ABC}  appcast-arm64.xml`,
        `${SHA_ABC}  Plexus-0.0.20-mac-x64.dmg`,
        `${SHA_ABC}  Plexus-0.0.20-mac-x64.zip`,
        `${SHA_ABC}  appcast-x64.xml`,
        `${SHA_ABC}  Plexus-0.0.20-win-x64-setup.exe`,
        `${SHA_ABC}  Plexus-0.0.20-linux-x86_64.AppImage`,
        `${SHA_ABC}  Plexus-0.0.20-linux-amd64.deb`,
        "",
      ].join("\n"),
    );

    await expect(
      verifyReleaseChecksums({ version: VERSION, dir, checksumsPath }),
    ).resolves.toHaveLength(9);
  });

  it("ignores hidden files such as .DS_Store when asserting the artifact set", async () => {
    const dir = makeReleaseDir();
    writeFileSync(join(dir, ".DS_Store"), "hidden");
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await expect(
      prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath }),
    ).resolves.toHaveLength(9);
  });

  it("fails when an expected artifact is missing or unexpected files are present", async () => {
    const dir = makeReleaseDir();
    rmSync(join(dir, "Plexus-0.0.20-win-x64-setup.exe"));
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await expect(prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /missing: Plexus-0\.0\.20-win-x64-setup\.exe/,
    );

    const extraDir = makeReleaseDir();
    writeFileSync(join(extraDir, "stale-0.0.19.dmg"), "stale");
    await expect(
      prepareReleaseArtifacts({
        version: VERSION,
        dir: extraDir,
        checksumsPath: join(makeTempDir(), CHECKSUMS_FILE_NAME),
      }),
    ).rejects.toThrow(/unexpected: stale-0\.0\.19\.dmg/);
  });

  it("fails when an artifact is empty", async () => {
    const dir = makeReleaseDir();
    writeFileSync(join(dir, "Plexus-0.0.20-linux-amd64.deb"), "");
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await expect(prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /empty/i,
    );
  });

  it("detects a tampered artifact, a missing artifact, and a tampered checksum", async () => {
    const dir = makeReleaseDir();
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath });

    writeFileSync(join(dir, "Plexus-0.0.20-mac-arm64.zip"), "tampered");
    await expect(verifyReleaseChecksums({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /checksum mismatch.*Plexus-0\.0\.20-mac-arm64\.zip/i,
    );

    // Restore content, then corrupt the checksum manifest itself.
    writeFileSync(join(dir, "Plexus-0.0.20-mac-arm64.zip"), "abc");
    writeFileSync(
      checksumsPath,
      readFileSync(checksumsPath, "utf8").replace(SHA_ABC, "0".repeat(64)),
      "utf8",
    );
    await expect(verifyReleaseChecksums({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /checksum mismatch/i,
    );

    // Missing artifact on disk.
    const missingDir = makeReleaseDir();
    const missingChecksums = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await prepareReleaseArtifacts({
      version: VERSION,
      dir: missingDir,
      checksumsPath: missingChecksums,
    });
    rmSync(join(missingDir, "Plexus-0.0.20-linux-x86_64.AppImage"));
    await expect(
      verifyReleaseChecksums({
        version: VERSION,
        dir: missingDir,
        checksumsPath: missingChecksums,
      }),
    ).rejects.toThrow(/missing|no such file|ENOENT/i);
  });

  it("rejects a checksum manifest with missing or unexpected entries", async () => {
    const dir = makeReleaseDir();
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    await prepareReleaseArtifacts({ version: VERSION, dir, checksumsPath });
    const original = readFileSync(checksumsPath, "utf8");

    const lines = original.trimEnd().split("\n");
    writeFileSync(checksumsPath, `${lines.slice(0, -1).join("\n")}\n`, "utf8");
    await expect(verifyReleaseChecksums({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /missing: Plexus-0\.0\.20-linux-amd64\.deb/,
    );

    writeFileSync(checksumsPath, `${original}${"f".repeat(64)}  stale-0.0.19.dmg\n`, "utf8");
    await expect(verifyReleaseChecksums({ version: VERSION, dir, checksumsPath })).rejects.toThrow(
      /unexpected: stale-0\.0\.19\.dmg/,
    );
  });
});

describe("checkPlatformArtifacts", () => {
  it("accepts the expected files plus bundler metadata", async () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "Plexus-0.0.20-linux-x86_64.AppImage"), "appimage");
    writeFileSync(join(dir, "Plexus-0.0.20-linux-amd64.deb"), "deb");
    writeFileSync(join(dir, "latest-linux.yml"), "metadata");
    writeFileSync(join(dir, "builder-debug.yml"), "metadata");

    await expect(
      checkPlatformArtifacts({ version: VERSION, platform: "linux", arch: "x64", dir }),
    ).resolves.toEqual(["Plexus-0.0.20-linux-x86_64.AppImage", "Plexus-0.0.20-linux-amd64.deb"]);
  });

  it("fails when an expected platform artifact is missing or empty", async () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "Plexus-0.0.20-mac-arm64.dmg"), "dmg");
    await expect(
      checkPlatformArtifacts({ version: VERSION, platform: "mac", arch: "arm64", dir }),
    ).rejects.toThrow(/Plexus-0\.0\.20-mac-arm64\.zip/);

    writeFileSync(join(dir, "Plexus-0.0.20-mac-arm64.zip"), "");
    await expect(
      checkPlatformArtifacts({ version: VERSION, platform: "mac", arch: "arm64", dir }),
    ).rejects.toThrow(/empty/i);
  });
});

describe("CLI", () => {
  it("prepares and verifies artifacts end to end", () => {
    const dir = makeReleaseDir();
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);

    const prepare = runCli([
      "prepare",
      "--version",
      VERSION,
      "--dir",
      dir,
      "--checksums",
      checksumsPath,
    ]);
    expect(prepare.status, prepare.stderr).toBe(0);
    expect(prepare.stdout).toMatch(/SHA256SUMS\.txt/);
    expect(readFileSync(checksumsPath, "utf8")).toContain(`${SHA_HELLO}  ${EXPECTED_ARTIFACTS[0]}`);

    const verify = runCli([
      "verify",
      "--version",
      VERSION,
      "--dir",
      dir,
      "--checksums",
      checksumsPath,
    ]);
    expect(verify.status, verify.stderr).toBe(0);
    expect(verify.stdout).toMatch(/verified 9/i);
  });

  it("exits non-zero when verification detects tampering", () => {
    const dir = makeReleaseDir();
    const checksumsPath = join(makeTempDir(), CHECKSUMS_FILE_NAME);
    expect(
      runCli(["prepare", "--version", VERSION, "--dir", dir, "--checksums", checksumsPath]).status,
    ).toBe(0);

    writeFileSync(join(dir, EXPECTED_ARTIFACTS[0]), "tampered");
    const verify = runCli([
      "verify",
      "--version",
      VERSION,
      "--dir",
      dir,
      "--checksums",
      checksumsPath,
    ]);
    expect(verify.status).toBe(1);
    expect(verify.stderr).toMatch(/checksum mismatch/i);
  });

  it("checks a platform artifact set", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "Plexus-0.0.20-win-x64-setup.exe"), "installer");
    const ok = runCli([
      "check-platform",
      "--version",
      VERSION,
      "--platform",
      "win",
      "--arch",
      "x64",
      "--dir",
      dir,
    ]);
    expect(ok.status, ok.stderr).toBe(0);

    rmSync(join(dir, "Plexus-0.0.20-win-x64-setup.exe"));
    const bad = runCli([
      "check-platform",
      "--version",
      VERSION,
      "--platform",
      "win",
      "--arch",
      "x64",
      "--dir",
      dir,
    ]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/Plexus-0\.0\.20-win-x64-setup\.exe/);
  });

  it("asserts uploaded GitHub release asset names", () => {
    const dir = makeTempDir();
    const assetsFile = join(dir, "assets.txt");
    writeFileSync(assetsFile, [...EXPECTED_ARTIFACTS, CHECKSUMS_FILE_NAME].join("\n"));

    const ok = runCli(["assert-assets", "--version", VERSION, "--assets", assetsFile]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/10 release assets/i);

    writeFileSync(assetsFile, `${EXPECTED_ARTIFACTS.join("\n")}\n`);
    const missing = runCli(["assert-assets", "--version", VERSION, "--assets", assetsFile]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/missing: SHA256SUMS\.txt/);

    writeFileSync(
      assetsFile,
      `${[...EXPECTED_ARTIFACTS, CHECKSUMS_FILE_NAME, "extra.bin"].join("\n")}\n`,
    );
    const extra = runCli(["assert-assets", "--version", VERSION, "--assets", assetsFile]);
    expect(extra.status).toBe(1);
    expect(extra.stderr).toMatch(/unexpected: extra\.bin/);
  });

  it("reports usage errors with a non-zero exit code", () => {
    const help = runCli(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/Usage:/);

    const missing = runCli(["prepare", "--version", VERSION]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/Usage:|--dir|--checksums/i);
  });
});
