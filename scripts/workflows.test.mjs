import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOWS_DIR = join(ROOT, ".github", "workflows");
const WORKFLOW_FILES = readdirSync(WORKFLOWS_DIR)
  .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
  .sort();

const WORKFLOWS = Object.fromEntries(
  WORKFLOW_FILES.map((file) => [file, parse(readFileSync(join(WORKFLOWS_DIR, file), "utf8"))]),
);

const rootPackage = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const lockfile = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));

function workflow(file) {
  const doc = WORKFLOWS[file];
  if (!doc) throw new Error(`missing workflow ${file}`);
  return doc;
}

function job(file, jobId) {
  const doc = workflow(file);
  const value = doc.jobs?.[jobId];
  if (!value) throw new Error(`${file} has no job ${jobId}`);
  return value;
}

function steps(doc, jobId) {
  const value = doc.jobs?.[jobId]?.steps;
  if (!Array.isArray(value)) throw new Error(`job ${jobId} has no steps`);
  return value;
}

function needsOf(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function jobsWithUses(doc) {
  return Object.entries(doc.jobs ?? {}).filter(([, value]) => typeof value.uses === "string");
}

function stepIndexByRun(doc, jobId, pattern) {
  const index = steps(doc, jobId).findIndex((step) => pattern.test(step.run ?? ""));
  if (index < 0) throw new Error(`no step in ${jobId} matches ${pattern}`);
  return index;
}

function allRunText(doc, jobId) {
  return steps(doc, jobId)
    .map((step) => step.run ?? "")
    .join("\n");
}

function workflowCallInputs(doc) {
  return doc.on?.workflow_call?.inputs ?? {};
}

/**
 * Windows profile junctions such as "Application Data" make Next's build glob
 * scan fail with EPERM. The workflow must run a Windows-only step that writes a
 * clean USERPROFILE/HOME to GITHUB_ENV before build/test/packaging steps.
 */
function windowsHomeIsolationStep(doc, jobId) {
  return steps(doc, jobId).find(
    (step) =>
      step.if === "runner.os == 'Windows'" &&
      typeof step.run === "string" &&
      step.run.includes("GITHUB_ENV") &&
      step.run.includes("RUNNER_TEMP") &&
      step.run.includes("USERPROFILE=") &&
      step.run.includes("HOME="),
  );
}

describe("workflow files", () => {
  it("includes the expected workflow set and every file parses as YAML", () => {
    expect(WORKFLOW_FILES).toEqual(
      expect.arrayContaining([
        "_e2e.yml",
        "_verify.yml",
        "ci.yml",
        "publish-npm.yml",
        "release-desktop.yml",
        "release.yml",
      ]),
    );
    for (const file of WORKFLOW_FILES) {
      const doc = workflow(file);
      expect(typeof doc.name, file).toBe("string");
      expect(Object.keys(doc.jobs ?? {}).length, file).toBeGreaterThan(0);
      expect(doc.on, file).toBeTruthy();
    }
  });
});

describe("release entry point and Trusted Publishing", () => {
  it("keeps publish-npm.yml as the only tag / manual-dispatch release entry", () => {
    const doc = workflow("publish-npm.yml");
    expect(doc.on?.workflow_call).toBeUndefined();
    expect(doc.on.push.tags).toEqual(["v*.*.*"]);
    expect(doc.on.workflow_dispatch.inputs.tag.required).toBe(true);

    const tagTriggered = WORKFLOW_FILES.filter((file) =>
      workflow(file).on?.push?.tags?.some((pattern) => pattern.startsWith("v")),
    );
    expect(tagTriggered).toEqual(["publish-npm.yml"]);

    for (const file of ["release.yml", "release-desktop.yml", "_verify.yml", "_e2e.yml"]) {
      expect(Object.keys(workflow(file).on)).toEqual(["workflow_call"]);
    }
    const ci = workflow("ci.yml");
    expect(ci.on.push.branches).toEqual(["master"]);
    expect(ci.on.push.tags).toBeUndefined();
    expect(ci.on.workflow_dispatch).toBeUndefined();
  });

  it("runs npm publish inside the entry workflow with OIDC permission", () => {
    const doc = workflow("publish-npm.yml");
    const npmJob = job("publish-npm.yml", "npm");
    expect(npmJob.uses).toBeUndefined();
    expect(npmJob["runs-on"]).toBe("ubuntu-latest");
    expect(npmJob.permissions["id-token"]).toBe("write");
    expect(allRunText(doc, "npm")).toContain("npm run release:npm");

    // No other workflow publishes to npm or requests an OIDC token.
    for (const file of WORKFLOW_FILES.filter((name) => name !== "publish-npm.yml")) {
      const text = JSON.stringify(workflow(file));
      expect(text, file).not.toMatch(/release:npm|npm publish|id-token|publish-npm/);
    }
  });

  it("uses one release concurrency group and never cancels a release in progress", () => {
    const doc = workflow("publish-npm.yml");
    expect(doc.concurrency.group).toContain("inputs.tag");
    expect(doc.concurrency.group).toContain("github.ref_name");
    expect(doc.concurrency["cancel-in-progress"]).toBe(false);
    for (const file of WORKFLOW_FILES.filter((name) => name !== "publish-npm.yml")) {
      const group = workflow(file).concurrency?.group ?? "";
      expect(group, file).not.toMatch(/^release-/);
    }
  });
});

describe("release gating and orchestration", () => {
  it("gates desktop builds on verify + e2e and gates publish on desktop success", () => {
    const doc = workflow("publish-npm.yml");
    const verify = job("publish-npm.yml", "verify");
    expect(verify.uses).toBe("./.github/workflows/_verify.yml");
    expect(needsOf(verify.needs)).toContain("resolve");
    expect(verify.with.ref).toBe("${{ needs.resolve.outputs.tag }}");

    const e2e = job("publish-npm.yml", "e2e");
    expect(e2e.uses).toBe("./.github/workflows/_e2e.yml");
    expect(e2e.with.ref).toBe("${{ needs.resolve.outputs.tag }}");
    expect(e2e.with.os).toBe("ubuntu-24.04");

    const desktop = job("publish-npm.yml", "desktop");
    expect(desktop.uses).toBe("./.github/workflows/release-desktop.yml");
    expect(needsOf(desktop.needs)).toEqual(expect.arrayContaining(["resolve", "verify", "e2e"]));
    expect(desktop.secrets).toBe("inherit");

    const npm = job("publish-npm.yml", "npm");
    expect(needsOf(npm.needs)).toEqual(
      expect.arrayContaining(["resolve", "verify", "e2e", "desktop"]),
    );

    const release = job("publish-npm.yml", "github-release");
    expect(release.uses).toBe("./.github/workflows/release.yml");
    expect(needsOf(release.needs)).toEqual(
      expect.arrayContaining(["resolve", "verify", "e2e", "desktop", "npm"]),
    );
    expect(release.permissions.contents).toBe("write");
  });

  it("keeps top-level permissions read-only and grants write scopes only where needed", () => {
    for (const file of WORKFLOW_FILES.filter((name) => name !== "release.yml")) {
      const doc = workflow(file);
      if (doc.permissions) {
        expect(doc.permissions.contents, file).toBe("read");
      }
      for (const [jobId, value] of Object.entries(doc.jobs ?? {})) {
        if (value.permissions?.["id-token"] === "write") {
          expect(`${file}:${jobId}`).toBe("publish-npm.yml:npm");
        }
        if (value.permissions?.contents === "write") {
          expect(`${file}:${jobId}`).toBe("publish-npm.yml:github-release");
        }
      }
    }
    // The reusable GitHub Release helper is the only workflow that requests
    // write access up front, and its caller job must grant the same scopes.
    expect(workflow("release.yml").permissions).toMatchObject({
      contents: "write",
      actions: "read",
    });
    expect(workflow("release.yml").jobs.publish.permissions).toBeUndefined();
  });

  it("removes release publishing from the reusable helpers", () => {
    const desktop = workflow("release-desktop.yml");
    const desktopRun = allRunText(desktop, "build");
    expect(desktopRun).not.toMatch(/gh release|npm publish|release:npm/);
    expect(JSON.stringify(desktop)).not.toMatch(/secrets\.GITHUB_TOKEN/);

    const release = workflow("release.yml");
    const releaseRun = allRunText(release, "publish");
    expect(releaseRun).not.toMatch(/npm publish|release:npm|id-token/);
    expect(releaseRun).toContain("gh release upload");
  });
});

describe("verify reusable workflow", () => {
  it("runs the full verify script, then typecheck, without browser E2E", () => {
    const doc = workflow("_verify.yml");
    const verify = job("_verify.yml", "verify");
    expect(verify["continue-on-error"]).toBe("${{ inputs.advisory }}");

    const verifyStep = stepIndexByRun(doc, "verify", /npm run verify/);
    const typecheckStep = stepIndexByRun(doc, "verify", /npm run typecheck/);
    expect(verifyStep).toBeLessThan(typecheckStep);

    const runs = allRunText(doc, "verify");
    expect(runs).toContain("npm ci");
    expect(runs).not.toMatch(/playwright|test:e2e|xvfb/);
    expect(runs).not.toContain("secrets.");

    const checkout = steps(doc, "verify").find((step) => step.uses === "actions/checkout@v4");
    expect(checkout.with.ref).toBe("${{ inputs.ref || github.sha }}");
    const setupNode = steps(doc, "verify").find((step) => step.uses === "actions/setup-node@v4");
    expect(setupNode.with.cache).toBe("npm");
    expect(setupNode.with["cache-dependency-path"]).toBe("package-lock.json");
  });

  it("isolates USERPROFILE/HOME for Windows verify builds and tests", () => {
    const doc = workflow("_verify.yml");
    const list = steps(doc, "verify");
    const isolation = windowsHomeIsolationStep(doc, "verify");
    expect(isolation).toBeTruthy();
    expect(isolation.if).toBe("runner.os == 'Windows'");

    const index = list.indexOf(isolation);
    const npmCi = list.findIndex((step) => step.run === "npm ci");
    const verifyStep = stepIndexByRun(doc, "verify", /npm run verify/);
    const typecheckStep = stepIndexByRun(doc, "verify", /npm run typecheck/);
    expect(index).toBeGreaterThan(npmCi);
    expect(index).toBeLessThan(verifyStep);
    expect(index).toBeLessThan(typecheckStep);
  });

  it("never puts continue-on-error on a reusable-workflow caller job", () => {
    for (const file of WORKFLOW_FILES) {
      for (const [jobId, value] of jobsWithUses(workflow(file))) {
        expect(value["continue-on-error"], `${file}:${jobId}`).toBeUndefined();
      }
    }
  });
});

describe("e2e reusable workflow", () => {
  it("builds, installs Chromium, and runs browser E2E on all platforms", () => {
    const doc = workflow("_e2e.yml");
    const e2e = job("_e2e.yml", "e2e");
    expect(e2e["continue-on-error"]).toBe("${{ inputs.advisory }}");
    expect(doc.env.PLAYWRIGHT_BROWSERS_PATH).toContain(".cache/ms-playwright");
    expect(doc.env.electron_config_cache).toBeUndefined();
    expect(doc.env.ELECTRON_SKIP_BINARY_DOWNLOAD).toBeUndefined();

    const runs = allRunText(doc, "e2e");
    expect(runs).toContain("npm ci");
    expect(runs).toContain("npm run build");
    expect(runs).toContain("npx playwright install --with-deps chromium");
    expect(runs).toContain("npx playwright install chromium");
    expect(runs).toContain("npm run test:e2e");
    expect(runs).not.toContain("xvfb-run");
    expect(runs).not.toMatch(/electron/i);

    const linuxInstall = steps(doc, "e2e").find(
      (step) => step.run === "npx playwright install --with-deps chromium",
    );
    expect(linuxInstall.if).toBe("runner.os == 'Linux'");
    const otherInstall = steps(doc, "e2e").find(
      (step) => step.run === "npx playwright install chromium",
    );
    expect(otherInstall.if).toBe("runner.os != 'Linux'");
    const testStep = steps(doc, "e2e").find((step) => step.run === "npm run test:e2e");
    expect(testStep.if).toBeUndefined();
  });

  it("caches Playwright before the steps that download it", () => {
    const doc = workflow("_e2e.yml");
    const list = steps(doc, "e2e");
    const cacheSteps = list
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => step.uses === "actions/cache@v4");
    expect(cacheSteps.map(({ step }) => step.with.path)).toEqual([".cache/ms-playwright"]);

    const npmCi = list.findIndex((step) => step.run === "npm ci");
    const playwrightCache = cacheSteps.find(
      ({ step }) => step.with.path === ".cache/ms-playwright",
    );
    const playwrightInstall = list.findIndex((step) =>
      (step.run ?? "").startsWith("npx playwright install"),
    );
    expect(playwrightCache.index).toBeLessThan(playwrightInstall);
    expect(npmCi).toBeLessThan(playwrightInstall);

    const failureUpload = list.find(
      (step) => step.uses === "actions/upload-artifact@v4" && step.if === "failure()",
    );
    expect(failureUpload).toBeTruthy();
    expect(failureUpload.with.name).toContain("playwright-");
    expect(failureUpload.with["retention-days"]).toBe(7);
  });

  it("does not require secrets or set POSIX-only steps outside Linux", () => {
    const doc = workflow("_e2e.yml");
    expect(JSON.stringify(doc)).not.toContain("secrets.");
    for (const step of steps(doc, "e2e")) {
      const run = step.run ?? "";
      if (/apt-get|--with-deps/.test(run)) {
        expect(step.if, run).toBe("runner.os == 'Linux'");
      }
    }
  });

  it("isolates USERPROFILE/HOME before the Windows build and E2E steps", () => {
    const doc = workflow("_e2e.yml");
    const list = steps(doc, "e2e");
    const isolation = windowsHomeIsolationStep(doc, "e2e");
    expect(isolation).toBeTruthy();
    expect(isolation.if).toBe("runner.os == 'Windows'");

    const index = list.indexOf(isolation);
    const npmCi = list.findIndex((step) => step.run === "npm ci");
    const build = list.findIndex((step) => step.run === "npm run build");
    const testStep = list.findIndex((step) => step.run === "npm run test:e2e");
    expect(index).toBeGreaterThan(npmCi);
    expect(index).toBeLessThan(build);
    expect(index).toBeLessThan(testStep);
  });
});

describe("ci workflow", () => {
  it("runs the full verify matrix plus advisory Windows and a separate required E2E job", () => {
    const doc = workflow("ci.yml");
    const verify = job("ci.yml", "verify");
    expect(verify.uses).toBe("./.github/workflows/_verify.yml");
    const matrix = verify.strategy.matrix.include;
    expect(matrix).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ os: "ubuntu-latest", node: "20.19.6", advisory: false }),
        expect.objectContaining({ os: "ubuntu-latest", node: "20.x", advisory: false }),
        expect.objectContaining({ os: "ubuntu-latest", node: "22.x", advisory: false }),
        expect.objectContaining({ os: "macos-latest", node: "20.x", advisory: false }),
        expect.objectContaining({ os: "macos-latest", node: "22.x", advisory: false }),
        expect.objectContaining({ os: "windows-latest", node: "22.x", advisory: true }),
      ]),
    );
    // Every non-Windows cell is required; Windows stays advisory.
    for (const entry of matrix) {
      expect(entry.advisory, JSON.stringify(entry)).toBe(entry.os.startsWith("windows"));
    }
    expect(verify.with.os).toBe("${{ matrix.os }}");
    expect(verify.with.node).toBe("${{ matrix.node }}");
    expect(verify.with.advisory).toBe("${{ matrix.advisory }}");

    const e2e = job("ci.yml", "e2e");
    expect(e2e.uses).toBe("./.github/workflows/_e2e.yml");
    expect(e2e.with.os).toBe("ubuntu-24.04");
    expect(e2e.with.advisory).toBeUndefined();

    const advisory = job("ci.yml", "e2e-advisory");
    expect(advisory.uses).toBe("./.github/workflows/_e2e.yml");
    expect(advisory.strategy.matrix.os).toEqual(
      expect.arrayContaining(["macos-latest", "windows-latest"]),
    );
    expect(advisory.with.os).toBe("${{ matrix.os }}");
    expect(advisory.with.advisory).toBe(true);

    const desktopDoc = workflow("ci.yml");
    const desktop = job("ci.yml", "desktop");
    expect(desktop["runs-on"]).toBe("ubuntu-24.04");
    const desktopList = steps(desktopDoc, "desktop");
    expect(desktopList.some((step) => step.uses === "dtolnay/rust-toolchain@stable")).toBe(true);
    expect(
      desktopList.some(
        (step) =>
          step.uses === "Swatinem/rust-cache@v2" &&
          step.with.workspaces.includes("apps/desktop/src-tauri"),
      ),
    ).toBe(true);
    expect(
      desktopList.some(
        (step) => step.uses === "actions/cache@v4" && step.with.path === "apps/desktop/.cache/node",
      ),
    ).toBe(true);
    const desktopLinuxDeps = desktopList.find((step) =>
      (step.run ?? "").includes("apt-get install"),
    );
    expect(desktopLinuxDeps.run).toContain("libwebkit2gtk-4.1-dev");
    expect(
      desktopList.find((step) => (step.run ?? "").startsWith("npm run dist:desktop"))?.run,
    ).toContain("--linux --x64");
    expect(desktopList.find((step) => (step.run ?? "").startsWith("cargo test"))?.run).toContain(
      "apps/desktop/src-tauri/Cargo.toml",
    );
    expect(
      desktopList.some((step) =>
        (step.run ?? "").includes("scripts/release-assets.mjs check-platform"),
      ),
    ).toBe(true);
  });
});

describe("desktop build reusable workflow", () => {
  it("builds the four-platform matrix on Tauri with Rust and Node-sidecar caches", () => {
    const doc = workflow("release-desktop.yml");
    const build = job("release-desktop.yml", "build");
    const matrix = build.strategy.matrix.include;
    expect(
      matrix.map(({ name, os, platform, arch, args }) => ({ name, os, platform, arch, args })),
    ).toEqual([
      {
        name: "macos-arm64",
        os: "macos-latest",
        platform: "mac",
        arch: "arm64",
        args: "--mac --arm64",
      },
      {
        name: "macos-x64",
        os: "macos-15-intel",
        platform: "mac",
        arch: "x64",
        args: "--mac --x64",
      },
      {
        name: "windows-x64",
        os: "windows-latest",
        platform: "win",
        arch: "x64",
        args: "--win --x64",
      },
      {
        name: "linux-x64",
        os: "ubuntu-latest",
        platform: "linux",
        arch: "x64",
        args: "--linux --x64",
      },
    ]);

    // Apple signing is still optional/ad-hoc here, but Sparkle update signing is
    // required for the macOS feed; old Electron-builder env vars must not linger.
    const text = JSON.stringify(doc);
    expect(text).not.toMatch(/CSC_LINK|CSC_KEY_PASSWORD|electron-builder|electron_config_cache/);
    expect(text).toContain("secrets.SPARKLE_PRIVATE_KEY");
    expect(text).toContain("secrets.APPLE_SIGNING_IDENTITY");
    expect(text).toContain("secrets.APPLE_ID");

    const list = steps(doc, "build");
    const nodeCache = list.find(
      (step) => step.uses === "actions/cache@v4" && step.with.path === "apps/desktop/.cache/node",
    );
    expect(nodeCache).toBeTruthy();
    expect(nodeCache.with.key).toContain("node-sidecar-20.19.6");
    const rustCache = list.find((step) => step.uses === "Swatinem/rust-cache@v2");
    expect(rustCache).toBeTruthy();
    expect(rustCache.with.workspaces).toContain("apps/desktop/src-tauri");
    const rustToolchain = list.find((step) => step.uses === "dtolnay/rust-toolchain@stable");
    expect(rustToolchain).toBeTruthy();

    const npmCi = list.findIndex((step) => step.run === "npm ci");
    expect(list.indexOf(nodeCache)).toBeLessThan(npmCi);
    expect(list.indexOf(rustCache)).toBeLessThan(npmCi);

    const linuxDeps = list.find((step) => (step.run ?? "").includes("apt-get install"));
    expect(linuxDeps.if).toBe("runner.os == 'Linux'");
    expect(linuxDeps.run).toContain("libwebkit2gtk-4.1-dev");
    expect(linuxDeps.run).toContain("libayatana-appindicator3-dev");
    expect(linuxDeps.run).toContain("patchelf");

    const packageStep = list.find(
      (step) =>
        step.if === "runner.os == 'macOS'" && (step.run ?? "").startsWith("npm run dist:desktop"),
    );
    expect(packageStep.run).toContain("${{ matrix.args }}");
    expect(packageStep.env.SPARKLE_PRIVATE_KEY).toBe("${{ secrets.SPARKLE_PRIVATE_KEY }}");
    expect(packageStep.env.SPARKLE_FEED_BASE_URL).toContain("releases/latest/download");
    expect(packageStep.env.APPLE_CERTIFICATE).toBe("${{ secrets.APPLE_CERTIFICATE }}");
    expect(packageStep.env.APPLE_CERTIFICATE_PASSWORD).toBe(
      "${{ secrets.APPLE_CERTIFICATE_PASSWORD }}",
    );
    expect(packageStep.env.APPLE_SIGNING_IDENTITY).toBe("${{ secrets.APPLE_SIGNING_IDENTITY }}");
    expect(packageStep.env.APPLE_ID).toBe("${{ secrets.APPLE_ID }}");
    expect(packageStep.env.APPLE_PASSWORD).toBe("${{ secrets.APPLE_PASSWORD }}");
    expect(packageStep.env.APPLE_TEAM_ID).toBe("${{ secrets.APPLE_TEAM_ID }}");

    const nonMacPackage = list.find(
      (step) =>
        step.if === "runner.os != 'macOS'" && (step.run ?? "").startsWith("npm run dist:desktop"),
    );
    expect(nonMacPackage).toBeTruthy();
    expect(nonMacPackage.env).toBeUndefined();

    const appcastStep = list.find((step) => (step.run ?? "").includes("scripts/appcast.mjs"));
    expect(appcastStep.if).toBe("runner.os == 'macOS'");
    expect(appcastStep.env.SPARKLE_PRIVATE_KEY).toBe("${{ secrets.SPARKLE_PRIVATE_KEY }}");
    expect(appcastStep.run).toContain("--version");
    expect(appcastStep.run).toContain("${{ inputs.version }}");
    expect(appcastStep.run).toContain("--arch");
    expect(appcastStep.run).toContain("${{ matrix.arch }}");
    expect(appcastStep.run).toContain("--download-url-prefix");
    expect(appcastStep.run).toContain("${{ inputs.tag }}");

    const checkStep = list.find((step) =>
      (step.run ?? "").includes("scripts/release-assets.mjs check-platform"),
    );
    expect(checkStep.run).toContain("--version");
    expect(checkStep.run).toContain("${{ inputs.version }}");
    expect(checkStep.run).toContain("${{ matrix.platform }}");
    expect(checkStep.run).toContain("${{ matrix.arch }}");
    expect(list.indexOf(packageStep)).toBeLessThan(list.indexOf(appcastStep));
    expect(list.indexOf(appcastStep)).toBeLessThan(list.indexOf(checkStep));
    expect(list.indexOf(nonMacPackage)).toBeLessThan(list.indexOf(checkStep));

    const upload = list.find((step) => step.uses === "actions/upload-artifact@v4");
    expect(upload.with.name).toBe("desktop-${{ matrix.name }}");
    expect(upload.with["if-no-files-found"]).toBe("error");
    expect(upload.with.path).toContain("apps/desktop/release/*.dmg");
    expect(upload.with.path).toContain("apps/desktop/release/appcast-*.xml");
    expect(upload.with.path).toContain("apps/desktop/release/*.AppImage");
    expect(upload.with.path).toContain("apps/desktop/release/*.deb");
  });

  it("isolates USERPROFILE/HOME before Windows desktop packaging", () => {
    const doc = workflow("release-desktop.yml");
    const list = steps(doc, "build");
    const isolation = windowsHomeIsolationStep(doc, "build");
    expect(isolation).toBeTruthy();
    expect(isolation.if).toBe("runner.os == 'Windows'");

    const index = list.indexOf(isolation);
    const npmCi = list.findIndex((step) => step.run === "npm ci");
    const packageIndex = list.findIndex((step) =>
      (step.run ?? "").startsWith("npm run dist:desktop"),
    );
    expect(index).toBeGreaterThan(npmCi);
    expect(index).toBeLessThan(packageIndex);
  });
});

describe("GitHub release helper workflow", () => {
  it("verifies artifacts/checksums and release timestamp before uploading once", () => {
    const doc = workflow("release.yml");
    const list = steps(doc, "publish");

    const download = list.find((step) => step.uses === "actions/download-artifact@v4");
    expect(download.with.pattern).toBe("desktop-*");
    expect(download.with["merge-multiple"]).toBe(true);

    const prepare = stepIndexByRun(doc, "publish", /release-assets\.mjs prepare/);
    const createOrUpdate = stepIndexByRun(doc, "publish", /gh release (create|edit)/);
    const verifyTimestamp = stepIndexByRun(doc, "publish", /verify-release\.mjs/);
    const upload = stepIndexByRun(doc, "publish", /gh release upload/);
    const assertAssets = stepIndexByRun(doc, "publish", /assert-assets/);

    // Artifact set + SHA256SUMS are validated before the release is touched;
    // the timestamp guard runs BEFORE assets are uploaded; assets are uploaded
    // exactly once and then their names are asserted.
    expect(prepare).toBeLessThan(createOrUpdate);
    expect(createOrUpdate).toBeLessThan(verifyTimestamp);
    expect(verifyTimestamp).toBeLessThan(upload);
    expect(upload).toBeLessThan(assertAssets);
    expect(allRunText(doc, "publish").match(/gh release upload/g)).toHaveLength(1);
    expect(allRunText(doc, "publish")).toContain("--clobber");
    expect(allRunText(doc, "publish")).toContain("SHA256SUMS.txt");
    expect(allRunText(doc, "publish")).toContain("gh release view");

    const checkout = list.find((step) => step.uses === "actions/checkout@v4");
    expect(checkout.with.ref).toContain("workflow_dispatch");
    expect(checkout.with.ref).toContain("default_branch");
    expect(checkout.with.ref).toContain("inputs.tag");
  });
});

describe("toolchain alignment", () => {
  it("pins Node 20.19.6 and aligns engines with Vite 8", () => {
    expect(readFileSync(join(ROOT, ".nvmrc"), "utf8").trim()).toBe("20.19.6");
    expect(rootPackage.engines.node).toBe("^20.19.0 || >=22.12.0");
    expect(lockfile.packages[""].engines.node).toBe("^20.19.0 || >=22.12.0");
    expect(rootPackage.devDependencies.yaml).toBeDefined();
    expect(lockfile.packages[""].devDependencies.yaml).toBe(rootPackage.devDependencies.yaml);
  });

  it("keeps browser E2E out of npm run verify", () => {
    const scripts = rootPackage.scripts;
    expect(scripts.verify).not.toContain("test:e2e");
    expect(scripts.verify).toContain("test:web");
    expect(scripts.verify).toContain("build");
    expect(scripts["test:e2e"]).toBe("playwright test");
    expect(scripts["test:all"]).toBe("npm run verify && npm run test:e2e");
  });

  it("forces LF checkout line endings for Windows via .gitattributes", () => {
    const attributes = readFileSync(join(ROOT, ".gitattributes"), "utf8");
    expect(attributes).not.toContain("\r");
    const lines = attributes
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    expect(lines).toContain("* text=auto eol=lf");
    // Binary assets must never be line-ending normalized.
    expect(lines).toContain("*.png binary");
    expect(lines).toContain("*.ico binary");
    expect(lines).toContain("*.icns binary");
  });
});
