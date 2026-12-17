import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupSandbox } from "./_setup.js";

const exec = promisify(execFile);

const sandbox = await setupSandbox("market-install");
// Avoid spawning `gh auth token`; every request goes through the mocked fetch.
process.env.GITHUB_TOKEN = "test-token";

const { computeSkillBundleFingerprint, parseSkillMarkdown, readSkillSidecar, readSkills } =
  await import("../src/store/skills.js");
const { installMarketSkill } = await import("../src/market/index.js");
const { toggleSkillAgent } = await import("../src/effective/index.js");
const { ALL_AGENTS, PLEXUS_PATHS } = await import("../src/store/paths.js");

const originalFetch = globalThis.fetch;
let fetchCalls: string[] = [];

afterAll(() => {
  globalThis.fetch = originalFetch;
  return sandbox.cleanup();
});

beforeEach(async () => {
  fetchCalls = [];
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SKILL_MD = [
  "---",
  "name: Demo Skill",
  "description: Demo skill for provenance tests",
  "license: MIT",
  "---",
  "# Demo Skill",
  "",
  "Use this skill for demos.",
  "",
].join("\n");

async function makeTarball(
  files: Record<string, string>,
  topDir: string,
  symlinks: Record<string, string> = {},
): Promise<Buffer> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-market-fixture-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, topDir, rel);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, content, "utf8");
    }
    for (const [rel, target] of Object.entries(symlinks)) {
      const linkPath = path.join(root, topDir, rel);
      await fs.mkdir(path.dirname(linkPath), { recursive: true });
      const targetStat = await fs.stat(target).catch(() => undefined);
      await fs.symlink(target, linkPath, targetStat?.isDirectory() ? "dir" : "file");
    }
    const tarPath = path.join(root, "fixture.tar.gz");
    await exec("tar", ["-czf", tarPath, "-C", root, topDir]);
    return await fs.readFile(tarPath);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

interface MockRepoOptions {
  repo: string;
  branch?: string;
  tarball: Buffer;
  commit?: string;
  commitStatus?: number;
}

function mockGitHub(options: MockRepoOptions): void {
  const { repo, branch = "main", tarball } = options;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push(url);
    if (url === `https://api.github.com/repos/${repo}`) {
      return Response.json({
        full_name: repo,
        name: repo.split("/")[1],
        description: "Fixture skill repo",
        default_branch: branch,
      });
    }
    if (url === `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`) {
      if (options.commitStatus && options.commitStatus !== 200) {
        return new Response("not found", { status: options.commitStatus });
      }
      return Response.json({ sha: options.commit ?? COMMIT });
    }
    if (url === `https://codeload.github.com/${repo}/tar.gz/${encodeURIComponent(branch)}`) {
      return new Response(tarball, { status: 200 });
    }
    return new Response("unexpected request", { status: 404 });
  }) as typeof fetch;
}

describe("market install provenance", () => {
  it("records source metadata and a stable fingerprint for a GitHub-installed skill", async () => {
    const tarball = await makeTarball(
      {
        "skills/demo/SKILL.md": SKILL_MD,
        "skills/demo/scripts/run.sh": "#!/bin/sh\necho demo\n",
        "README.md": "# repo readme\n",
      },
      "demo-skill-main",
    );
    mockGitHub({ repo: "acme/demo-skill", tarball });

    const result = await installMarketSkill("acme/demo-skill");

    expect(result).toMatchObject({ ok: true, repo: "acme/demo-skill", id: "demo-skill" });

    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "demo-skill");
    const fingerprint = await computeSkillBundleFingerprint(skillDir);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const sidecar = await readSkillSidecar("personal", "demo-skill");
    expect(sidecar?.enabledAgents).toEqual(ALL_AGENTS);
    expect(sidecar?.source).toMatchObject({
      provider: "github",
      repo: "acme/demo-skill",
      ref: "main",
      commit: COMMIT,
      path: "skills/demo/SKILL.md",
      fingerprint,
    });
    expect(Number.isNaN(Date.parse(sidecar?.source?.installedAt ?? ""))).toBe(false);

    // SKILL.md frontmatter stays agent-native; provenance lives in the sidecar.
    const raw = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    expect(parseSkillMarkdown(raw).frontmatter).toEqual({
      name: "Demo Skill",
      description: "Demo skill for provenance tests",
      license: "MIT",
    });
    expect(raw).not.toContain("fingerprint");
    expect(raw).not.toContain("acme/demo-skill");
    expect(raw).not.toContain("plexus_");

    // Resources next to the selected SKILL.md come along; repo-root files do not.
    await expect(fs.readFile(path.join(skillDir, "scripts", "run.sh"), "utf8")).resolves.toBe(
      "#!/bin/sh\necho demo\n",
    );
    await expect(fs.access(path.join(skillDir, "README.md"))).rejects.toThrow();

    // The store loader exposes the same provenance.
    const [skill] = await readSkills("personal");
    expect(skill.source).toEqual(sidecar?.source);

    // Toggling an agent rewrites the sidecar and SKILL.md; provenance and the
    // canonical bundle fingerprint must survive.
    await toggleSkillAgent({ id: "demo-skill", agent: "codex", enabled: false });
    const afterToggle = await readSkillSidecar("personal", "demo-skill");
    expect(afterToggle?.source).toEqual(sidecar?.source);
    expect(afterToggle?.enabledAgents).not.toContain("codex");
    expect(await computeSkillBundleFingerprint(skillDir)).toBe(fingerprint);

    // The recorded fingerprint tracks local bundle edits.
    await fs.appendFile(path.join(skillDir, "scripts", "run.sh"), "echo edited\n", "utf8");
    expect(await computeSkillBundleFingerprint(skillDir)).not.toBe(sidecar?.source?.fingerprint);
  });

  it("still installs with source metadata when commit resolution fails", async () => {
    const tarball = await makeTarball({ "SKILL.md": SKILL_MD }, "root-skill-main");
    mockGitHub({ repo: "acme/root-skill", tarball, commitStatus: 404 });

    const result = await installMarketSkill("acme/root-skill");

    expect(result).toMatchObject({ ok: true, repo: "acme/root-skill", id: "root-skill" });

    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "root-skill");
    const sidecar = await readSkillSidecar("personal", "root-skill");
    const fingerprint = await computeSkillBundleFingerprint(skillDir);
    expect(sidecar?.source).toMatchObject({
      provider: "github",
      repo: "acme/root-skill",
      ref: "main",
      path: "SKILL.md",
      fingerprint,
    });
    expect(sidecar?.source?.commit).toBeUndefined();
    expect(fetchCalls).toEqual(
      expect.arrayContaining([
        "https://api.github.com/repos/acme/root-skill",
        "https://api.github.com/repos/acme/root-skill/commits/main",
        "https://codeload.github.com/acme/root-skill/tar.gz/main",
      ]),
    );
  });

  it("rejects a SKILL.md without usable frontmatter, matching update validation", async () => {
    const cases = [
      { content: "# Not a valid skill\n", pattern: /frontmatter/i },
      { content: "---\ndescription: Missing name\n---\n# Body\n", pattern: /name/i },
    ];
    for (const [index, testCase] of cases.entries()) {
      const repo = `acme/invalid-skill-${index}`;
      const tarball = await makeTarball({ "SKILL.md": testCase.content }, `invalid-${index}-main`);
      mockGitHub({ repo, tarball });

      const result = await installMarketSkill(repo);

      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/invalid/i);
      expect(result.error).toMatch(testCase.pattern);
      await expect(
        fs.access(path.join(PLEXUS_PATHS.personal, "skills", `invalid-skill-${index}`)),
      ).rejects.toThrow();
    }
  });

  it("rejects a selected SKILL.md symlink that points outside the extracted repo", async () => {
    const outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-market-outside-"));
    try {
      const outsideSkill = path.join(outsideRoot, "SKILL.md");
      await fs.writeFile(outsideSkill, SKILL_MD, "utf8");
      const tarball = await makeTarball({ "README.md": "# repo\n" }, "linked-skill-main", {
        "SKILL.md": outsideSkill,
      });
      mockGitHub({ repo: "acme/linked-skill", tarball });

      const result = await installMarketSkill("acme/linked-skill");

      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/regular|outside|escape|symlink/i);
      await expect(
        fs.access(path.join(PLEXUS_PATHS.personal, "skills", "linked-skill")),
      ).rejects.toThrow();
    } finally {
      await fs.rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it("rejects sibling resources whose symlink escapes the extracted repository", async () => {
    const outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-market-outside-"));
    try {
      await fs.writeFile(path.join(outsideRoot, "secret.txt"), "outside content", "utf8");
      const tarball = await makeTarball({ "SKILL.md": SKILL_MD }, "escape-skill-main", {
        references: outsideRoot,
      });
      mockGitHub({ repo: "acme/escape-skill", tarball });

      const result = await installMarketSkill("acme/escape-skill");

      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/outside the downloaded repository|escape|symlink/i);
      await expect(
        fs.access(path.join(PLEXUS_PATHS.personal, "skills", "escape-skill")),
      ).rejects.toThrow();
    } finally {
      await fs.rm(outsideRoot, { recursive: true, force: true });
    }
  });
});
