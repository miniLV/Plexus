import { describe, expect, it } from "vitest";
import {
  DesktopTargetError,
  parseDesktopArgs,
  platformFromNodePlatform,
  resolveDesktopTarget,
  resolveHostTarget,
  selectDevTarget,
  selectPackageTarget,
  selectStageTarget,
} from "../src/targets.js";

describe("resolveDesktopTarget", () => {
  it.each([
    ["mac", "arm64", "aarch64-apple-darwin"],
    ["mac", "x64", "x86_64-apple-darwin"],
    ["win", "x64", "x86_64-pc-windows-msvc"],
    ["linux", "x64", "x86_64-unknown-linux-gnu"],
  ] as const)("maps %s/%s to %s", (platform, arch, triple) => {
    expect(resolveDesktopTarget(platform, arch)).toEqual({ platform, arch, triple });
  });

  it("rejects unsupported platform/arch combinations", () => {
    expect(() => resolveDesktopTarget("win", "arm64")).toThrow(DesktopTargetError);
    expect(() => resolveDesktopTarget("linux", "arm64")).toThrow(/Unsupported desktop target/);
  });
});

describe("parseDesktopArgs", () => {
  it("parses platform and arch flags in long and short form", () => {
    expect(parseDesktopArgs(["--mac", "--arm64"])).toEqual({
      platform: "mac",
      arch: "arm64",
      dir: false,
      skipBuild: false,
      help: false,
      passthrough: [],
    });
    expect(parseDesktopArgs(["-w", "--x64"])).toMatchObject({ platform: "win", arch: "x64" });
    expect(parseDesktopArgs(["-l", "--x64"])).toMatchObject({ platform: "linux", arch: "x64" });
    expect(parseDesktopArgs(["-m", "--x64"])).toMatchObject({ platform: "mac", arch: "x64" });
  });

  it("parses --dir, --skip-build, and --help", () => {
    expect(parseDesktopArgs(["--dir", "--skip-build"])).toMatchObject({
      dir: true,
      skipBuild: true,
      help: false,
    });
    expect(parseDesktopArgs(["--help"])).toMatchObject({ help: true });
    expect(parseDesktopArgs(["-h"])).toMatchObject({ help: true });
  });

  it("forwards arguments after -- untouched", () => {
    expect(parseDesktopArgs(["--mac", "--arm64", "--", "--verbose", "--debug"])).toMatchObject({
      platform: "mac",
      arch: "arm64",
      passthrough: ["--verbose", "--debug"],
    });
  });

  it("accepts the same flag twice but rejects conflicting platforms/arches", () => {
    expect(parseDesktopArgs(["--mac", "--mac"]).platform).toBe("mac");
    expect(() => parseDesktopArgs(["--mac", "--win"])).toThrow(/only one platform/);
    expect(() => parseDesktopArgs(["--arm64", "--x64"])).toThrow(/only one architecture/);
  });

  it("rejects unsupported architectures and unknown/positional arguments", () => {
    expect(() => parseDesktopArgs(["--universal"])).toThrow(/Unsupported architecture flag/);
    expect(() => parseDesktopArgs(["--win", "--ia32"])).toThrow(/Unsupported architecture flag/);
    expect(() => parseDesktopArgs(["--bogus"])).toThrow(/Unknown option "--bogus"/);
    expect(() => parseDesktopArgs(["mac"])).toThrow(/Unexpected argument "mac"/);
  });
});

describe("host and target selection", () => {
  it("maps Node platform/arch values to desktop targets", () => {
    expect(platformFromNodePlatform("darwin")).toBe("mac");
    expect(platformFromNodePlatform("win32")).toBe("win");
    expect(platformFromNodePlatform("linux")).toBe("linux");
    expect(platformFromNodePlatform("freebsd")).toBeNull();

    expect(resolveHostTarget({ hostPlatform: "darwin", hostArch: "arm64" })).toEqual({
      platform: "mac",
      arch: "arm64",
      triple: "aarch64-apple-darwin",
    });
    expect(resolveHostTarget({ hostPlatform: "win32", hostArch: "x64" })).toEqual({
      platform: "win",
      arch: "x64",
      triple: "x86_64-pc-windows-msvc",
    });
  });

  it("rejects unsupported hosts", () => {
    expect(() => resolveHostTarget({ hostPlatform: "freebsd", hostArch: "x64" })).toThrow(
      /Unsupported host platform/,
    );
    expect(() => resolveHostTarget({ hostPlatform: "linux", hostArch: "arm64" })).toThrow(
      /Unsupported host target/,
    );
  });

  it("defaults packaging to the host target", () => {
    const parsed = parseDesktopArgs([]);
    expect(selectPackageTarget(parsed, { hostPlatform: "darwin", hostArch: "arm64" })).toEqual({
      platform: "mac",
      arch: "arm64",
      triple: "aarch64-apple-darwin",
    });
  });

  it("defaults --mac on Apple Silicon to arm64 and honours explicit --x64", () => {
    const host = { hostPlatform: "darwin", hostArch: "arm64" };
    expect(selectPackageTarget(parseDesktopArgs(["--mac"]), host).arch).toBe("arm64");
    expect(selectPackageTarget(parseDesktopArgs(["--mac", "--x64"]), host)).toMatchObject({
      platform: "mac",
      arch: "x64",
      triple: "x86_64-apple-darwin",
    });
  });

  it("rejects packaging for another platform (Tauri bundles are host-only)", () => {
    const host = { hostPlatform: "darwin", hostArch: "arm64" };
    expect(() => selectPackageTarget(parseDesktopArgs(["--win", "--x64"]), host)).toThrow(
      /Cannot package win\/x64 on a mac host/,
    );
    expect(() => selectPackageTarget(parseDesktopArgs(["--linux", "--x64"]), host)).toThrow(
      /Cannot package linux\/x64 on a mac host/,
    );
  });

  it("rejects unsupported arch combos on the host platform", () => {
    expect(() =>
      selectPackageTarget(parseDesktopArgs(["--win", "--arm64"]), {
        hostPlatform: "win32",
        hostArch: "x64",
      }),
    ).toThrow(/Unsupported desktop target/);
  });

  it("allows staging another supported platform/arch", () => {
    const host = { hostPlatform: "darwin", hostArch: "arm64" };
    expect(selectStageTarget(parseDesktopArgs(["--win"]), host)).toEqual({
      platform: "win",
      arch: "x64",
      triple: "x86_64-pc-windows-msvc",
    });
    expect(selectStageTarget(parseDesktopArgs(["--linux", "--x64"]), host)).toEqual({
      platform: "linux",
      arch: "x64",
      triple: "x86_64-unknown-linux-gnu",
    });
    expect(selectStageTarget(parseDesktopArgs([]), host).arch).toBe("arm64");
  });

  it("keeps tauri dev on the host target", () => {
    const host = { hostPlatform: "darwin", hostArch: "arm64" };
    expect(selectDevTarget(parseDesktopArgs([]), host).arch).toBe("arm64");
    expect(selectDevTarget(parseDesktopArgs(["--mac", "--arm64"]), host).arch).toBe("arm64");
    expect(() => selectDevTarget(parseDesktopArgs(["--win"]), host)).toThrow(/host target/);
    expect(() => selectDevTarget(parseDesktopArgs(["--mac", "--x64"]), host)).toThrow(
      /host architecture/,
    );
  });
});
