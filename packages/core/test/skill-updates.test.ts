import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupSandbox } from "./_setup.js";

const exec = promisify(execFile);

const sandbox = await setupSandbox("skill-updates");
// Avoid spawning `gh auth token`; every request goes through the mocked fetch.
process.env.GITHUB_TOKEN = "test-token";

const {
  applySkillUpdate,
  applySkillUpdates,
  checkSkillUpdate,
  checkSkillUpdates,
  installMarketSkill,
} = await import("../src/market/index.js");
const { listBackups, restoreSnapshot } = await import("../src/backup/index.js");
const { toggleSkillAgent } = await import("../src/effective/index.js");
const { readMCP } = await import("../src/store/mcp.js");
const {
  computeSkillBundleFingerprint,
  readSkillSidecar,
  readSkills,
  writeSkill,
  writeSkillSourceMetadata,
} = await import("../src/store/skills.js");
const { AGENT_PATHS, ALL_AGENTS, PLEXUS_PATHS } = await import("../src/store/paths.js");

const originalFetch = globalThis.fetch;

afterAll(() => {
  globalThis.fetch = originalFetch;
  return sandbox.cleanup();
});

const REPO = "acme/demo-skill";
const SKILL_ID = "demo-skill";
const OTHER_REPO = "acme/other-skill";
const EDITED_REPO = "acme/edited-skill";
const C1 = "1111111111111111111111111111111111111111";
const C2 = "2222222222222222222222222222222222222222";

const SKILL_MD_V1 = [
  "---",
  "name: Demo Skill",
  "description: Demo skill for update tests",
  "license: MIT",
  "---",
  "# Demo Skill",
  "",
  "Version one instructions.",
  "",
].join("\n");

const SKILL_MD_V2 = [
  "---",
  "name: Demo Skill",
  "description: Demo skill for update tests",
  "license: MIT",
  "---",
  "# Demo Skill",
  "",
  "Version two instructions.",
  "",
].join("\n");

const V1_FILES: Record<string, string> = {
  "skills/demo/SKILL.md": SKILL_MD_V1,
  "skills/demo/scripts/run.sh": "#!/bin/sh\necho v1\n",
  "skills/demo/references/old.md": "# Old reference\n",
  "README.md": "# repo readme\n",
};

const V2_FILES: Record<string, string> = {
  "skills/demo/SKILL.md": SKILL_MD_V2,
  "skills/demo/scripts/run.sh": "#!/bin/sh\necho v2\n",
  "skills/demo/references/new.md": "# New reference\n",
};

let tarballV1: Buffer;
let tarballV2: Buffer;

async function makeTarball(files: Record<string, string>, topDir: string): Promise<Buffer> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-update-fixture-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, topDir, rel);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, content, "utf8");
    }
    const tarPath = path.join(root, "fixture.tar.gz");
    await exec("tar", ["-czf", tarPath, "-C", root, topDir]);
    return await fs.readFile(tarPath);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

interface MockRepo {
  branch: string;
  commit: string;
  commitStatus: number;
  repoStatus: number;
  tarballStatus: number;
  tarballs: Map<string, Buffer>;
  defaultTarball: Buffer;
}

const repos = new Map<string, MockRepo>();
let state: MockRepo;
let fetchCalls: string[] = [];

function baseRepoState(commit: string, tarball: Buffer, branch = "main"): MockRepo {
  return {
    branch,
    commit,
    commitStatus: 200,
    repoStatus: 200,
    tarballStatus: 200,
    tarballs: new Map([
      [branch, tarball],
      [commit, tarball],
    ]),
    defaultTarball: tarball,
  };
}

function registerRepo(repo: string, commit: string, tarball: Buffer): MockRepo {
  const repoState = baseRepoState(commit, tarball);
  repos.set(repo, repoState);
  return repoState;
}

function makeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push(url);

    const metaMatch = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)$/);
    if (metaMatch) {
      const repoKey = `${metaMatch[1]}/${metaMatch[2]}`;
      const repo = repos.get(repoKey);
      if (!repo) return new Response("not found", { status: 404 });
      if (repo.repoStatus !== 200) return new Response("not found", { status: repo.repoStatus });
      return Response.json({
        full_name: repoKey,
        name: metaMatch[2],
        description: "Fixture skill repo",
        default_branch: repo.branch,
      });
    }

    const commitMatch = url.match(
      /^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/,
    );
    if (commitMatch) {
      const repoKey = `${commitMatch[1]}/${commitMatch[2]}`;
      const repo = repos.get(repoKey);
      if (!repo) return new Response("not found", { status: 404 });
      if (repo.commitStatus !== 200) {
        return new Response("not found", { status: repo.commitStatus });
      }
      return Response.json({ sha: repo.commit });
    }

    const tarballMatch = url.match(
      /^https:\/\/codeload\.github\.com\/([^/]+)\/([^/]+)\/tar\.gz\/(.+)$/,
    );
    if (tarballMatch) {
      const repoKey = `${tarballMatch[1]}/${tarballMatch[2]}`;
      const repo = repos.get(repoKey);
      if (!repo) return new Response("not found", { status: 404 });
      if (repo.tarballStatus !== 200) {
        return new Response("not found", { status: repo.tarballStatus });
      }
      const revision = decodeURIComponent(tarballMatch[3]);
      return new Response(repo.tarballs.get(revision) ?? repo.defaultTarball, { status: 200 });
    }

    return new Response("unexpected request", { status: 404 });
  }) as typeof fetch;
}

async function resetHome(): Promise<void> {
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
  for (const dir of [".claude", ".cursor", ".codex", ".gemini", ".qwen", ".factory", ".dsh"]) {
    await fs.rm(path.join(sandbox.home, dir), { recursive: true, force: true });
  }
  await fs.rm(path.join(sandbox.home, ".config", "opencode"), { recursive: true, force: true });
  await fs.rm(path.join(sandbox.home, ".claude.json"), { force: true });
  // Mark Claude Code and Codex as installed so sync fan-out has real targets.
  await fs.mkdir(path.join(sandbox.home, ".claude"), { recursive: true });
  await fs.mkdir(path.join(sandbox.home, ".codex"), { recursive: true });
}

function resetUpstream(): void {
  repos.clear();
  state = baseRepoState(C1, tarballV1);
  repos.set(REPO, state);
}

function publishV2(): void {
  state.commit = C2;
  state.tarballs.set("main", tarballV2);
  state.tarballs.set(C2, tarballV2);
  state.defaultTarball = tarballV2;
}

async function writeManualSkill(id: string): Promise<void> {
  await writeSkill({
    id,
    name: id,
    description: `${id} manual skill`,
    body: `# ${id}\n`,
    layer: "personal",
    enabledAgents: ALL_AGENTS,
  });
}

async function installDemoSkill(): Promise<void> {
  const result = await installMarketSkill(REPO);
  expect(result).toMatchObject({ ok: true, id: SKILL_ID });
}

async function installRepo(repo: string): Promise<void> {
  const result = await installMarketSkill(repo);
  expect(result).toMatchObject({ ok: true });
}

async function makeRootSkillTarball(
  name: string,
  version: string,
  topDir: string,
): Promise<Buffer> {
  return makeTarball(
    {
      "SKILL.md": `---\nname: ${name}\ndescription: ${name} skill\n---\n# ${name}\n${version}\n`,
      "scripts/run.sh": `#!/bin/sh\necho ${version}\n`,
    },
    topDir,
  );
}

function skillDir(): string {
  return path.join(PLEXUS_PATHS.personal, "skills", SKILL_ID);
}

function nativeSkillDir(agent: "claude-code" | "codex"): string {
  return path.join(AGENT_PATHS[agent].skillsDir, SKILL_ID);
}

beforeAll(async () => {
  tarballV1 = await makeTarball(V1_FILES, "demo-skill-main");
  tarballV2 = await makeTarball(V2_FILES, "demo-skill-main");
});

beforeEach(async () => {
  await resetHome();
  resetUpstream();
  fetchCalls = [];
  globalThis.fetch = makeFetch();
});

describe("skill update checks", () => {
  it("reports untracked skills as no-source and clean tracked skills as up-to-date", async () => {
    await writeManualSkill("manual-skill");
    await installDemoSkill();

    const report = await checkSkillUpdates();
    const byId = new Map(report.skills.map((skill) => [skill.id, skill]));

    expect(byId.get("manual-skill")).toMatchObject({
      status: "no-source",
      tracked: false,
      localModified: false,
      updateAvailable: false,
    });
    expect(byId.get("manual-skill")?.source).toBeUndefined();

    expect(byId.get(SKILL_ID)).toMatchObject({
      status: "up-to-date",
      tracked: true,
      localModified: false,
      updateAvailable: false,
      installedCommit: C1,
      upstreamCommit: C1,
    });
    expect(byId.get(SKILL_ID)?.source).toMatchObject({
      provider: "github",
      repo: REPO,
      ref: "main",
      path: "skills/demo/SKILL.md",
    });
    expect(Number.isNaN(Date.parse(report.checkedAt))).toBe(false);
  });

  it("reports an update when the tracked ref moves to a newer upstream commit", async () => {
    await installDemoSkill();
    expect((await checkSkillUpdate(SKILL_ID)).status).toBe("up-to-date");

    publishV2();
    const check = await checkSkillUpdate(SKILL_ID);

    expect(check).toMatchObject({
      id: SKILL_ID,
      status: "update-available",
      tracked: true,
      localModified: false,
      updateAvailable: true,
      installedCommit: C1,
      upstreamCommit: C2,
      upstreamRef: "main",
    });
    expect(check.currentFingerprint).toBe(check.installedFingerprint);
    expect(fetchCalls).toContain(`https://api.github.com/repos/${REPO}/commits/main`);
  });

  it("reports a locally edited skill as modified even when upstream also changed", async () => {
    await installDemoSkill();
    await fs.appendFile(path.join(skillDir(), "scripts", "run.sh"), "echo local-edit\n", "utf8");
    publishV2();

    const check = await checkSkillUpdate(SKILL_ID);

    expect(check).toMatchObject({
      status: "modified",
      tracked: true,
      localModified: true,
      updateAvailable: true,
      upstreamCommit: C2,
    });
    expect(check.currentFingerprint).not.toBe(check.installedFingerprint);
  });

  it("reports a locally edited skill as modified when upstream is unchanged", async () => {
    await installDemoSkill();
    await fs.appendFile(path.join(skillDir(), "SKILL.md"), "\nLocal note.\n", "utf8");

    const check = await checkSkillUpdate(SKILL_ID);

    expect(check).toMatchObject({
      status: "modified",
      localModified: true,
      updateAvailable: false,
      installedCommit: C1,
      upstreamCommit: C1,
    });
  });

  it("reports a deleted source repository as a visible check error", async () => {
    await installDemoSkill();
    state.repoStatus = 404;
    state.commitStatus = 404;

    const check = await checkSkillUpdate(SKILL_ID);

    expect(check.status).toBe("error");
    expect(check.code).toBe("source-not-found");
    expect(check.error).toMatch(/was not found on GitHub/);
    expect(check.localModified).toBe(false);
  });

  it("reports GitHub rate limits as a visible check error", async () => {
    await installDemoSkill();
    state.commitStatus = 403;

    const check = await checkSkillUpdate(SKILL_ID);

    expect(check.status).toBe("error");
    expect(check.code).toBe("upstream-error");
    expect(check.error).toMatch(/rate limit/i);
  });
});

describe("applying a skill update", () => {
  it("replaces the canonical bundle, records provenance, syncs enabled agents, and backs up the previous state", async () => {
    await installDemoSkill();
    const before = await readSkillSidecar("personal", SKILL_ID);
    const previousInstalledAt = Date.parse(before?.source?.installedAt ?? "");
    await new Promise((resolve) => setTimeout(resolve, 5));

    publishV2();
    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({
      ok: true,
      id: SKILL_ID,
      updated: true,
      commit: C2,
    });
    expect(result.error).toBeUndefined();
    expect(result.backup).toBeTruthy();
    expect(result.results?.map((r) => r.agent).sort()).toEqual(["claude-code", "codex"]);
    expect(result.results?.every((r) => r.errors.length === 0)).toBe(true);

    // The resolved upstream commit is what gets downloaded and recorded.
    expect(fetchCalls).toContain(`https://api.github.com/repos/${REPO}/commits/main`);
    expect(fetchCalls).toContain(`https://codeload.github.com/${REPO}/tar.gz/${C2}`);

    // The canonical bundle is replaced wholesale: new files appear, stale ones go.
    const canonicalSkillMd = await fs.readFile(path.join(skillDir(), "SKILL.md"), "utf8");
    expect(canonicalSkillMd).toContain("Version two instructions.");
    await expect(fs.readFile(path.join(skillDir(), "scripts", "run.sh"), "utf8")).resolves.toBe(
      "#!/bin/sh\necho v2\n",
    );
    await expect(fs.readFile(path.join(skillDir(), "references", "new.md"), "utf8")).resolves.toBe(
      "# New reference\n",
    );
    await expect(fs.access(path.join(skillDir(), "references", "old.md"))).rejects.toThrow();

    // Source metadata is refreshed; enabledAgents and repo/ref/path are preserved.
    const fingerprint = await computeSkillBundleFingerprint(skillDir());
    const sidecar = await readSkillSidecar("personal", SKILL_ID);
    expect(sidecar?.enabledAgents).toEqual(ALL_AGENTS);
    expect(sidecar?.source).toMatchObject({
      provider: "github",
      repo: REPO,
      ref: "main",
      commit: C2,
      path: "skills/demo/SKILL.md",
      fingerprint,
    });
    expect(Date.parse(sidecar?.source?.installedAt ?? "")).toBeGreaterThanOrEqual(
      previousInstalledAt,
    );
    expect(sidecar?.source?.installedAt).not.toBe(before?.source?.installedAt);
    expect(result.fingerprint).toBe(fingerprint);
    expect(result.source).toEqual(sidecar?.source);

    // Every installed and enabled agent reflects the new bundle.
    for (const agent of ["claude-code", "codex"] as const) {
      const nativeDir = nativeSkillDir(agent);
      await expect(fs.readFile(path.join(nativeDir, "SKILL.md"), "utf8")).resolves.toContain(
        "Version two instructions.",
      );
      await expect(fs.readFile(path.join(nativeDir, "scripts", "run.sh"), "utf8")).resolves.toBe(
        "#!/bin/sh\necho v2\n",
      );
      await expect(fs.access(path.join(nativeDir, "references", "old.md"))).rejects.toThrow();
    }

    // The previous canonical bundle and affected agent files are in the backups.
    const backups = await listBackups();
    const snapshot = backups.find((backup) => backup.dir === result.backup);
    expect(snapshot).toBeTruthy();
    const canonicalEntry = snapshot?.entries.find((entry) => entry.originalPath === skillDir());
    expect(canonicalEntry?.kind).toBe("directory");
    await expect(
      fs.readFile(path.join(canonicalEntry!.backupPath, "SKILL.md"), "utf8"),
    ).resolves.toContain("Version one instructions.");
    await expect(
      fs.readFile(path.join(canonicalEntry!.backupPath, "references", "old.md"), "utf8"),
    ).resolves.toBe("# Old reference\n");

    for (const agent of ["claude-code", "codex"] as const) {
      const nativeEntry = snapshot?.entries.find(
        (entry) => entry.originalPath === nativeSkillDir(agent),
      );
      expect(nativeEntry?.kind).toBe("directory");
      await expect(
        fs.readFile(path.join(nativeEntry!.backupPath, "SKILL.md"), "utf8"),
      ).resolves.toContain("Version one instructions.");
      await expect(
        fs.readFile(path.join(nativeEntry!.backupPath, "scripts", "run.sh"), "utf8"),
      ).resolves.toBe("#!/bin/sh\necho v1\n");
    }

    // The updated skill now checks as up to date.
    const after = await checkSkillUpdate(SKILL_ID);
    expect(after).toMatchObject({
      status: "up-to-date",
      localModified: false,
      updateAvailable: false,
      installedCommit: C2,
      upstreamCommit: C2,
    });
  });

  it("refuses to overwrite local edits without force, then replaces them when forced", async () => {
    await installDemoSkill();
    const localEdit = "#!/bin/sh\necho local-edit\n";
    await fs.writeFile(path.join(skillDir(), "scripts", "run.sh"), localEdit, "utf8");
    publishV2();
    const backupsBefore = (await listBackups()).length;

    const refused = await applySkillUpdate({ id: SKILL_ID });

    expect(refused).toMatchObject({
      ok: false,
      id: SKILL_ID,
      updated: false,
      code: "local-modified",
    });
    expect(refused.error).toMatch(/local modifications/i);
    expect((await listBackups()).length).toBe(backupsBefore);
    await expect(fs.readFile(path.join(skillDir(), "scripts", "run.sh"), "utf8")).resolves.toBe(
      localEdit,
    );
    await expect(
      fs.readFile(path.join(nativeSkillDir("claude-code"), "scripts", "run.sh"), "utf8"),
    ).resolves.toBe(localEdit);
    expect((await checkSkillUpdate(SKILL_ID)).status).toBe("modified");

    const forced = await applySkillUpdate({ id: SKILL_ID, force: true });

    expect(forced).toMatchObject({ ok: true, id: SKILL_ID, updated: true, commit: C2 });
    await expect(fs.readFile(path.join(skillDir(), "scripts", "run.sh"), "utf8")).resolves.toBe(
      "#!/bin/sh\necho v2\n",
    );
    await expect(
      fs.readFile(path.join(nativeSkillDir("codex"), "scripts", "run.sh"), "utf8"),
    ).resolves.toBe("#!/bin/sh\necho v2\n");
    expect(await checkSkillUpdate(SKILL_ID)).toMatchObject({
      status: "up-to-date",
      localModified: false,
      updateAvailable: false,
    });
  });

  it("requires force to reset local edits even when upstream did not move", async () => {
    await installDemoSkill();
    await fs.appendFile(path.join(skillDir(), "SKILL.md"), "\nLocal only.\n", "utf8");
    const backupsBefore = (await listBackups()).length;

    const refused = await applySkillUpdate({ id: SKILL_ID });
    expect(refused.code).toBe("local-modified");
    expect((await listBackups()).length).toBe(backupsBefore);

    const forced = await applySkillUpdate({ id: SKILL_ID, force: true });

    expect(forced).toMatchObject({ ok: true, updated: true, commit: C1 });
    await expect(fs.readFile(path.join(skillDir(), "SKILL.md"), "utf8")).resolves.not.toContain(
      "Local only.",
    );
  });

  it("preserves enabledAgents across an update and syncs only enabled agents", async () => {
    await installDemoSkill();
    await toggleSkillAgent({ id: SKILL_ID, agent: "codex", enabled: false });
    const beforeEnabled = (await readSkillSidecar("personal", SKILL_ID))?.enabledAgents;
    expect(beforeEnabled).not.toContain("codex");
    await expect(fs.access(nativeSkillDir("codex"))).rejects.toThrow();

    publishV2();
    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result.ok).toBe(true);
    const sidecar = await readSkillSidecar("personal", SKILL_ID);
    expect(sidecar?.enabledAgents).toEqual(beforeEnabled);
    await expect(fs.access(nativeSkillDir("codex"))).rejects.toThrow();
    await expect(
      fs.readFile(path.join(nativeSkillDir("claude-code"), "SKILL.md"), "utf8"),
    ).resolves.toContain("Version two instructions.");
    expect(result.results?.find((r) => r.agent === "codex")?.applied.skills).toBe(0);
    expect(result.results?.find((r) => r.agent === "claude-code")?.applied.skills).toBe(1);
  });

  it("syncs through the store -> agents path without importing native-only config", async () => {
    await installDemoSkill();
    const nativeOnlyDir = path.join(AGENT_PATHS["claude-code"].skillsDir, "native-only");
    await fs.mkdir(nativeOnlyDir, { recursive: true });
    await fs.writeFile(
      path.join(nativeOnlyDir, "SKILL.md"),
      "---\nname: Native Only\ndescription: Native skill\n---\n# Native\n",
      "utf8",
    );
    const claudeConfig = JSON.parse(
      await fs.readFile(AGENT_PATHS["claude-code"].mcpPath, "utf8"),
    ) as Record<string, unknown>;
    const existingMcp = (claudeConfig.mcpServers as Record<string, unknown> | undefined) ?? {};
    await fs.writeFile(
      AGENT_PATHS["claude-code"].mcpPath,
      JSON.stringify(
        {
          ...claudeConfig,
          auth: "keep-me",
          mcpServers: { ...existingMcp, native: { command: "node", args: ["native"] } },
        },
        null,
        2,
      ),
      "utf8",
    );

    publishV2();
    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result.ok).toBe(true);
    // Native-only items were not imported into the canonical store.
    expect((await readSkills("personal")).map((skill) => skill.id)).toEqual([SKILL_ID]);
    expect(await readMCP("personal")).toEqual([]);
    // Agent-owned config survived the sync untouched.
    const afterConfig = JSON.parse(
      await fs.readFile(AGENT_PATHS["claude-code"].mcpPath, "utf8"),
    ) as { auth?: string; mcpServers?: Record<string, unknown> };
    expect(afterConfig.auth).toBe("keep-me");
    expect(afterConfig.mcpServers?.native).toMatchObject({ command: "node", args: ["native"] });
    // The native-only skill stays an agent-local folder (not promoted).
    await fs.access(path.join(nativeOnlyDir, "SKILL.md"));
  });

  it("leaves a clean, up-to-date skill untouched when apply is called", async () => {
    await installDemoSkill();
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: true, updated: false, commit: C1 });
    expect(result.backup).toBeUndefined();
    expect((await listBackups()).length).toBe(backupsBefore);
    await expect(fs.readFile(path.join(skillDir(), "SKILL.md"), "utf8")).resolves.toContain(
      "Version one instructions.",
    );
  });

  it("keeps local edits intact when a forced update fails upstream validation", async () => {
    await installDemoSkill();
    const localEdit = "#!/bin/sh\necho local-edit\n";
    await fs.writeFile(path.join(skillDir(), "scripts", "run.sh"), localEdit, "utf8");
    const movedTarball = await makeTarball(
      { "skills/moved/SKILL.md": SKILL_MD_V2 },
      "demo-skill-main",
    );
    state.commit = C2;
    state.tarballs.set(C2, movedTarball);
    state.defaultTarball = movedTarball;
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID, force: true });

    expect(result).toMatchObject({ ok: false, updated: false, code: "missing-skill-file" });
    expect((await listBackups()).length).toBe(backupsBefore);
    await expect(fs.readFile(path.join(skillDir(), "scripts", "run.sh"), "utf8")).resolves.toBe(
      localEdit,
    );
    await expect(
      fs.readFile(path.join(nativeSkillDir("claude-code"), "scripts", "run.sh"), "utf8"),
    ).resolves.toBe(localEdit);
  });

  it("restores the pre-update snapshot to recover the previous bundle and agent links", async () => {
    await installDemoSkill();
    publishV2();
    const result = await applySkillUpdate({ id: SKILL_ID });
    expect(result.ok).toBe(true);

    const snapshot = (await listBackups()).find((backup) => backup.dir === result.backup);
    expect(snapshot).toBeTruthy();
    const restored = await restoreSnapshot(snapshot!.id);

    expect(restored.errors).toEqual([]);
    await expect(fs.readFile(path.join(skillDir(), "SKILL.md"), "utf8")).resolves.toContain(
      "Version one instructions.",
    );
    await expect(fs.readFile(path.join(skillDir(), "references", "old.md"), "utf8")).resolves.toBe(
      "# Old reference\n",
    );
    for (const agent of ["claude-code", "codex"] as const) {
      await expect(
        fs.readFile(path.join(nativeSkillDir(agent), "SKILL.md"), "utf8"),
      ).resolves.toContain("Version one instructions.");
    }
  });

  it("treats an install without a resolved commit as updatable and records the commit on apply", async () => {
    state.commitStatus = 404; // install's best-effort commit lookup fails
    await installDemoSkill();
    let sidecar = await readSkillSidecar("personal", SKILL_ID);
    expect(sidecar?.source?.commit).toBeUndefined();

    state.commitStatus = 200;
    publishV2();
    const check = await checkSkillUpdate(SKILL_ID);
    expect(check).toMatchObject({
      status: "update-available",
      updateAvailable: true,
      installedCommit: undefined,
      upstreamCommit: C2,
    });

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: true, updated: true, commit: C2 });
    sidecar = await readSkillSidecar("personal", SKILL_ID);
    expect(sidecar?.source?.commit).toBe(C2);
  });
});

describe("skill update errors are non-destructive", () => {
  async function expectCanonicalAndAgentsAtV1(): Promise<void> {
    await expect(fs.readFile(path.join(skillDir(), "SKILL.md"), "utf8")).resolves.toContain(
      "Version one instructions.",
    );
    for (const agent of ["claude-code", "codex"] as const) {
      await expect(
        fs.readFile(path.join(nativeSkillDir(agent), "SKILL.md"), "utf8"),
      ).resolves.toContain("Version one instructions.");
    }
  }

  it("fails clearly for a deleted source repository without writing", async () => {
    await installDemoSkill();
    state.repoStatus = 404;
    state.commitStatus = 404;
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: false, updated: false, code: "source-not-found" });
    expect(result.error).toMatch(/was not found on GitHub/);
    expect((await listBackups()).length).toBe(backupsBefore);
    await expectCanonicalAndAgentsAtV1();
  });

  it("fails when the recorded SKILL.md path is missing upstream and does not rediscover the layout", async () => {
    await installDemoSkill();
    const movedTarball = await makeTarball(
      { "skills/moved/SKILL.md": SKILL_MD_V2, "skills/moved/scripts/run.sh": "echo moved\n" },
      "demo-skill-main",
    );
    state.commit = C2;
    state.tarballs.set("main", movedTarball);
    state.tarballs.set(C2, movedTarball);
    state.defaultTarball = movedTarball;
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: false, updated: false, code: "missing-skill-file" });
    expect(result.error).toContain("skills/demo/SKILL.md");
    expect(result.error).not.toContain("skills/moved");
    expect((await listBackups()).length).toBe(backupsBefore);
    await expectCanonicalAndAgentsAtV1();
  });

  it("fails clearly when the upstream SKILL.md is invalid", async () => {
    await installDemoSkill();
    const invalidTarball = await makeTarball(
      { "skills/demo/SKILL.md": "# Not a valid skill\n" },
      "demo-skill-main",
    );
    state.commit = C2;
    state.tarballs.set(C2, invalidTarball);
    state.defaultTarball = invalidTarball;
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: false, updated: false, code: "invalid-skill-file" });
    expect(result.error).toMatch(/frontmatter/i);
    expect((await listBackups()).length).toBe(backupsBefore);
    await expectCanonicalAndAgentsAtV1();
  });

  it("fails clearly on GitHub rate limits without writing", async () => {
    await installDemoSkill();
    state.commitStatus = 403;
    const backupsBefore = (await listBackups()).length;

    const result = await applySkillUpdate({ id: SKILL_ID });

    expect(result).toMatchObject({ ok: false, updated: false, code: "upstream-error" });
    expect(result.error).toMatch(/rate limit/i);
    expect((await listBackups()).length).toBe(backupsBefore);
    await expectCanonicalAndAgentsAtV1();
  });

  it("reports not-found, no-source, and invalid recorded paths without writing", async () => {
    await writeManualSkill("manual-skill");
    const missing = await applySkillUpdate({ id: "missing-skill" });
    expect(missing).toMatchObject({ ok: false, code: "not-found" });

    const untracked = await applySkillUpdate({ id: "manual-skill" });
    expect(untracked).toMatchObject({ ok: false, code: "no-source" });

    // A tracked skill whose recorded source path is missing cannot be updated.
    await writeSkill({
      id: "pathless-skill",
      name: "Pathless",
      description: "Pathless skill",
      body: "# Pathless\n",
      layer: "personal",
      enabledAgents: ALL_AGENTS,
    });
    const pathlessDir = path.join(PLEXUS_PATHS.personal, "skills", "pathless-skill");
    const fingerprint = await computeSkillBundleFingerprint(pathlessDir);
    await writeSkillSourceMetadata("personal", "pathless-skill", {
      provider: "github",
      repo: REPO,
      ref: "main",
      commit: C1,
      fingerprint,
    });

    const check = await checkSkillUpdate("pathless-skill");
    expect(check).toMatchObject({ status: "error", code: "invalid-source" });
    expect(check.error).toMatch(/no recorded source path/i);

    const pathless = await applySkillUpdate({ id: "pathless-skill" });
    expect(pathless).toMatchObject({ ok: false, code: "invalid-source" });
    expect(pathless.error).toMatch(/no recorded source path/i);
  });
});

describe("updating all skills", () => {
  it("updates eligible skills, reports unchanged/untracked, and protects locally edited skills", async () => {
    const otherV1 = await makeRootSkillTarball("Other Skill", "v1", "other-skill-main");
    const editedV1 = await makeTarball(
      {
        "skills/edited/SKILL.md":
          "---\nname: Edited Skill\ndescription: Edited skill\n---\n# Edited\nv1\n",
        "skills/edited/scripts/run.sh": "#!/bin/sh\necho edited-v1\n",
      },
      "edited-skill-main",
    );
    const editedV2 = await makeTarball(
      {
        "skills/edited/SKILL.md":
          "---\nname: Edited Skill\ndescription: Edited skill\n---\n# Edited\nv2\n",
        "skills/edited/scripts/run.sh": "#!/bin/sh\necho edited-v2\n",
      },
      "edited-skill-main",
    );
    const editedState = registerRepo(EDITED_REPO, C1, editedV1);
    registerRepo(OTHER_REPO, C1, otherV1);

    await installDemoSkill();
    await installRepo(OTHER_REPO);
    await installRepo(EDITED_REPO);
    await writeManualSkill("manual-skill");

    publishV2();
    await fs.writeFile(
      path.join(PLEXUS_PATHS.personal, "skills", "edited-skill", "scripts", "run.sh"),
      "#!/bin/sh\necho local-edit\n",
      "utf8",
    );
    editedState.commit = C2;
    editedState.tarballs.set(C2, editedV2);
    editedState.defaultTarball = editedV2;

    const first = await applySkillUpdates();

    expect(first).toMatchObject({ ok: true, updated: 1, unchanged: 1, failed: 0 });
    expect(first.results.map((result) => result.id)).toEqual(["demo-skill", "other-skill"]);
    expect(first.skipped.map((skip) => ({ id: skip.id, reason: skip.reason }))).toEqual([
      { id: "edited-skill", reason: "local-modified" },
      { id: "manual-skill", reason: "no-source" },
    ]);
    await expect(
      fs.readFile(
        path.join(PLEXUS_PATHS.personal, "skills", "demo-skill", "scripts", "run.sh"),
        "utf8",
      ),
    ).resolves.toBe("#!/bin/sh\necho v2\n");
    await expect(
      fs.readFile(
        path.join(PLEXUS_PATHS.personal, "skills", "other-skill", "scripts", "run.sh"),
        "utf8",
      ),
    ).resolves.toBe("#!/bin/sh\necho v1\n");
    await expect(
      fs.readFile(
        path.join(PLEXUS_PATHS.personal, "skills", "edited-skill", "scripts", "run.sh"),
        "utf8",
      ),
    ).resolves.toBe("#!/bin/sh\necho local-edit\n");

    const forced = await applySkillUpdates({ force: true });

    expect(forced).toMatchObject({ ok: true, updated: 1, unchanged: 2, failed: 0 });
    expect(forced.results.map((result) => result.id)).toEqual([
      "demo-skill",
      "edited-skill",
      "other-skill",
    ]);
    expect(forced.skipped.map((skip) => skip.id)).toEqual(["manual-skill"]);
    await expect(
      fs.readFile(
        path.join(PLEXUS_PATHS.personal, "skills", "edited-skill", "scripts", "run.sh"),
        "utf8",
      ),
    ).resolves.toBe("#!/bin/sh\necho edited-v2\n");
  });

  it("reports per-skill failures without aborting other updates", async () => {
    const otherV1 = await makeRootSkillTarball("Other Skill", "v1", "other-skill-main");
    const otherState = registerRepo(OTHER_REPO, C1, otherV1);

    await installDemoSkill();
    await installRepo(OTHER_REPO);
    publishV2();
    otherState.commitStatus = 404;
    otherState.repoStatus = 404;

    const result = await applySkillUpdates();

    expect(result.ok).toBe(false);
    expect(result.updated).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.results.map((entry) => [entry.id, entry.ok, entry.code])).toEqual([
      ["demo-skill", true, undefined],
      ["other-skill", false, "source-not-found"],
    ]);
  });
});
