import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DownloadNodeArchiveOptions,
  type ExtractNodeArchive,
  type ExtractNodeArchiveOptions,
  NODE_VERSION,
  NodeSidecarError,
  ensureNodeSidecar,
  nodeSidecarFileName,
  resolveNodeDistribution,
} from "../src/node.js";
import { type DesktopTarget, DesktopTargetError, resolveDesktopTarget } from "../src/targets.js";
import { cleanupTempDirs, makeTempDir, writeFile } from "./helpers.js";

const FAKE_NODE_BYTES = Buffer.from("#!/bin/sh\necho fake-node\n");
const TAR_GZ_MAGIC = Buffer.from([0x1f, 0x8b, 0x08, 0x00]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function archiveMagicFor(target: DesktopTarget): Buffer {
  return target.platform === "win" ? ZIP_MAGIC : TAR_GZ_MAGIC;
}

function makeFakeDownload(target: DesktopTarget, magic: Buffer = archiveMagicFor(target)) {
  const calls: DownloadNodeArchiveOptions[] = [];
  const download = async (options: DownloadNodeArchiveOptions): Promise<void> => {
    calls.push(options);
    await mkdir(path.dirname(options.destination), { recursive: true });
    await writeFile(options.destination, magic);
  };
  return { calls, download };
}

function makeFakeExtract(overrides: { skipBinary?: boolean } = {}) {
  const calls: ExtractNodeArchiveOptions[] = [];
  const extract: ExtractNodeArchive = (options) => {
    calls.push(options);
    if (overrides.skipBinary) return;
    const extracted = path.join(
      options.destinationDir,
      options.distribution.archiveTopDir,
      ...options.distribution.binaryPathInArchive.split("/"),
    );
    mkdirSync(path.dirname(extracted), { recursive: true });
    writeFileSync(extracted, FAKE_NODE_BYTES);
  };
  return { calls, extract };
}

afterEach(cleanupTempDirs);

describe("resolveNodeDistribution", () => {
  it.each([
    [
      "mac",
      "arm64",
      "node-v20.19.6-darwin-arm64.tar.gz",
      "node-v20.19.6-darwin-arm64",
      "bin/node",
      "node",
    ],
    [
      "mac",
      "x64",
      "node-v20.19.6-darwin-x64.tar.gz",
      "node-v20.19.6-darwin-x64",
      "bin/node",
      "node",
    ],
    ["win", "x64", "node-v20.19.6-win-x64.zip", "node-v20.19.6-win-x64", "node.exe", "node.exe"],
    [
      "linux",
      "x64",
      "node-v20.19.6-linux-x64.tar.gz",
      "node-v20.19.6-linux-x64",
      "bin/node",
      "node",
    ],
  ] as const)(
    "maps %s/%s to the Node 20.19.6 archive",
    (platform, arch, archiveName, topDir, binary, executable) => {
      const distribution = resolveNodeDistribution(resolveDesktopTarget(platform, arch));
      expect(distribution.archiveName).toBe(archiveName);
      expect(distribution.archiveUrl).toBe(`https://nodejs.org/dist/v20.19.6/${archiveName}`);
      expect(distribution.archiveTopDir).toBe(topDir);
      expect(distribution.binaryPathInArchive).toBe(binary);
      expect(distribution.executableName).toBe(executable);
      expect(distribution.version).toBe("20.19.6");
    },
  );

  it("pins the same Node version as .nvmrc", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const nvmrc = readFileSync(path.join(repoRoot, ".nvmrc"), "utf8").trim();
    expect(nvmrc).toBe(NODE_VERSION);
  });

  it("rejects unsupported target objects", () => {
    expect(() =>
      resolveNodeDistribution({
        platform: "win",
        arch: "arm64",
        triple: "aarch64-pc-windows-msvc",
      }),
    ).toThrow(DesktopTargetError);
  });
});

describe("nodeSidecarFileName", () => {
  it("uses the Tauri target triple and .exe on Windows only", () => {
    expect(nodeSidecarFileName(resolveDesktopTarget("mac", "arm64"))).toBe(
      "node-aarch64-apple-darwin",
    );
    expect(nodeSidecarFileName(resolveDesktopTarget("mac", "x64"))).toBe(
      "node-x86_64-apple-darwin",
    );
    expect(nodeSidecarFileName(resolveDesktopTarget("linux", "x64"))).toBe(
      "node-x86_64-unknown-linux-gnu",
    );
    expect(nodeSidecarFileName(resolveDesktopTarget("win", "x64"))).toBe(
      "node-x86_64-pc-windows-msvc.exe",
    );
  });
});

describe("ensureNodeSidecar", () => {
  it("downloads, caches, extracts, and stages the Node sidecar for macOS arm64", async () => {
    const appDir = makeTempDir("plexus-node-");
    const target = resolveDesktopTarget("mac", "arm64");
    const { calls, download } = makeFakeDownload(target);
    const { calls: extractCalls, extract } = makeFakeExtract();
    const logs: string[] = [];

    const result = await ensureNodeSidecar({
      appDir,
      target,
      download,
      extract,
      log: (message) => logs.push(message),
    });

    const expectedArchive = path.join(
      appDir,
      ".cache",
      "node",
      "node-v20.19.6-darwin-arm64.tar.gz",
    );
    const expectedBinary = path.join(appDir, "src-tauri", "binaries", "node-aarch64-apple-darwin");
    expect(result.downloaded).toBe(true);
    expect(result.binaryPath).toBe(expectedBinary);
    expect(result.archivePath).toBe(expectedArchive);
    expect(result.bytes).toBe(FAKE_NODE_BYTES.length);
    expect(result.target).toEqual(target);
    expect(existsSync(expectedArchive)).toBe(true);
    expect(existsSync(expectedBinary)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://nodejs.org/dist/v20.19.6/node-v20.19.6-darwin-arm64.tar.gz");
    expect(extractCalls).toHaveLength(1);
    expect(extractCalls[0].archivePath).toBe(expectedArchive);
    expect(logs.join("\n")).toContain("staged Node 20.19.6 sidecar");
    if (process.platform !== "win32") {
      expect(statSync(expectedBinary).mode & 0o111).not.toBe(0);
    }

    // Second run reuses the cached archive without network access.
    const second = await ensureNodeSidecar({ appDir, target, download, extract });
    expect(second.downloaded).toBe(false);
    expect(calls).toHaveLength(1);
    expect(existsSync(expectedBinary)).toBe(true);
  });

  it("re-downloads when the cached archive is corrupt", async () => {
    const appDir = makeTempDir("plexus-node-corrupt-");
    const target = resolveDesktopTarget("mac", "arm64");
    const cacheDir = path.join(appDir, ".cache", "node");
    await mkdir(cacheDir, { recursive: true });
    writeFileSync(
      path.join(cacheDir, "node-v20.19.6-darwin-arm64.tar.gz"),
      Buffer.from("not-a-gzip"),
    );

    const { calls, download } = makeFakeDownload(target);
    const { extract } = makeFakeExtract();
    const result = await ensureNodeSidecar({ appDir, target, download, extract });

    expect(result.downloaded).toBe(true);
    expect(calls).toHaveLength(1);
    expect(existsSync(result.binaryPath)).toBe(true);
  });

  it("rejects an invalid downloaded archive and leaves no cache entry", async () => {
    const appDir = makeTempDir("plexus-node-invalid-");
    const target = resolveDesktopTarget("mac", "arm64");
    const { download } = makeFakeDownload(target, Buffer.from("<html>bad gateway</html>"));
    const { extract } = makeFakeExtract();

    await expect(ensureNodeSidecar({ appDir, target, download, extract })).rejects.toThrow(
      /not a valid gzip archive/,
    );

    expect(
      existsSync(path.join(appDir, ".cache", "node", "node-v20.19.6-darwin-arm64.tar.gz")),
    ).toBe(false);
    expect(
      existsSync(path.join(appDir, "src-tauri", "binaries", "node-aarch64-apple-darwin")),
    ).toBe(false);
  });

  it("reports network failures with the requested URL", async () => {
    const appDir = makeTempDir("plexus-node-network-");
    const target = resolveDesktopTarget("linux", "x64");
    const { extract } = makeFakeExtract();
    const download = async (): Promise<void> => {
      throw new Error("getaddrinfo ENOTFOUND nodejs.org");
    };

    await expect(ensureNodeSidecar({ appDir, target, download, extract })).rejects.toThrow(
      /Could not download Node 20\.19\.6[\s\S]*nodejs\.org/,
    );
    expect(
      existsSync(path.join(appDir, "src-tauri", "binaries", "node-x86_64-unknown-linux-gnu")),
    ).toBe(false);
  });

  it("fails cleanly when extraction does not produce the Node binary", async () => {
    const appDir = makeTempDir("plexus-node-missing-binary-");
    const target = resolveDesktopTarget("linux", "x64");
    const { download } = makeFakeDownload(target);
    const { extract } = makeFakeExtract({ skipBinary: true });

    await expect(ensureNodeSidecar({ appDir, target, download, extract })).rejects.toThrow(
      NodeSidecarError,
    );

    const binariesDir = path.join(appDir, "src-tauri", "binaries");
    expect(existsSync(path.join(binariesDir, "node-x86_64-unknown-linux-gnu"))).toBe(false);
    expect(readdirSync(binariesDir).filter((name) => name.startsWith(".node-extract-"))).toEqual(
      [],
    );
  });

  it("stages a .exe sidecar and zip archive for Windows targets", async () => {
    const appDir = makeTempDir("plexus-node-win-");
    const target = resolveDesktopTarget("win", "x64");
    const { calls, download } = makeFakeDownload(target);
    const { extract } = makeFakeExtract();

    const result = await ensureNodeSidecar({ appDir, target, download, extract });

    expect(path.basename(result.binaryPath)).toBe("node-x86_64-pc-windows-msvc.exe");
    expect(path.basename(result.archivePath)).toBe("node-v20.19.6-win-x64.zip");
    expect(calls[0].url).toBe("https://nodejs.org/dist/v20.19.6/node-v20.19.6-win-x64.zip");
    expect(result.downloaded).toBe(true);
    expect(existsSync(result.binaryPath)).toBe(true);
  });
});
