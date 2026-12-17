import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import { setupSandbox } from "./_setup.js";

const sandbox = await setupSandbox("skills");
const { commitStagedSkillBundle, deleteSkill, readSkills, stageSkillBundle, writeSkill } =
  await import("../src/store/skills.js");
const { removeSkillEverywhere } = await import("../src/effective/index.js");
const { runSync } = await import("../src/sync/index.js");
const { AGENT_PATHS, ALL_AGENTS, PLEXUS_PATHS } = await import("../src/store/paths.js");

afterAll(() => sandbox.cleanup());

beforeEach(async () => {
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
  await fs.rm(path.join(sandbox.home, ".claude"), { recursive: true, force: true });
  await fs.rm(path.join(sandbox.home, "external-skills"), { recursive: true, force: true });
});

function frontmatter(raw: string): Record<string, unknown> {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  expect(match).not.toBeNull();
  return YAML.parse(match?.[1] ?? "") as Record<string, unknown>;
}

describe("Skill store markdown normalization", () => {
  it("unwraps nested SKILL.md frontmatter and keeps a non-empty description", async () => {
    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "plantuml");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        "name: plantuml",
        'description: ""',
        "---",
        "---",
        "name: plantuml",
        "description: **MANDATORY** - Use when creating PlantUML diagrams.",
        "---",
        "# PlantUML",
        "",
      ].join("\n"),
      "utf8",
    );

    const [skill] = await readSkills("personal");

    expect(skill.description).toBe("**MANDATORY** - Use when creating PlantUML diagrams.");
    expect(skill.body).toBe("# PlantUML\n");

    await writeSkill(skill);
    const raw = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    const fm = frontmatter(raw);

    expect(fm.description).toBe("**MANDATORY** - Use when creating PlantUML diagrams.");
    expect(raw.slice(raw.indexOf("---\n", 4))).not.toContain("name: plantuml");
    expect(raw).not.toContain("plexus_");
  });

  const CRLF_SKILL = [
    "---",
    "name: crlf-demo",
    "description: Use when testing CRLF frontmatter.",
    "---",
    "# CRLF demo",
    "",
  ].join("\r\n");
  const NAME_ONLY_STUB = "---\nname: crlf-demo\ndescription: crlf-demo\n---\n";

  it.each([
    ["parses CRLF frontmatter instead of prepending a name-only stub", CRLF_SKILL],
    ["repairs a CRLF skill that already has the name-only stub", NAME_ONLY_STUB + CRLF_SKILL],
  ])("%s", async (_title, content) => {
    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "crlf-demo");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, "SKILL.md"), content, "utf8");

    const [skill] = await readSkills("personal");
    expect(skill.description).toBe("Use when testing CRLF frontmatter.");

    await writeSkill(skill);
    const raw = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    expect(frontmatter(raw).description).toBe("Use when testing CRLF frontmatter.");
    expect(raw.match(/^---\r?$/gm)).toHaveLength(2);
  });

  it("persists enabledAgents in a .plexus.json sidecar, not in SKILL.md frontmatter", async () => {
    await writeSkill({
      id: "plantuml",
      name: "plantuml",
      description: "PlantUML diagrams",
      body: "# PlantUML\n",
      layer: "personal",
      enabledAgents: ["codex"],
    });

    const raw = await fs.readFile(
      path.join(PLEXUS_PATHS.personal, "skills", "plantuml", "SKILL.md"),
      "utf8",
    );
    expect(raw).not.toContain("plexus_id");
    expect(raw).not.toContain("plexus_enabled_agents");

    const sidecar = JSON.parse(
      await fs.readFile(
        path.join(PLEXUS_PATHS.personal, "skills", "plantuml", ".plexus.json"),
        "utf8",
      ),
    ) as { enabledAgents: string[] };
    expect(sidecar.enabledAgents).toEqual(["codex"]);

    const [skill] = await readSkills("personal");
    expect(skill.enabledAgents).toEqual(["codex"]);
  });

  it("defaults enabledAgents to ALL_AGENTS when the sidecar is missing", async () => {
    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "no-sidecar");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      ["---", "name: no-sidecar", "description: Local skill", "---", "# Body"].join("\n"),
      "utf8",
    );

    const [skill] = await readSkills("personal");
    expect(skill.id).toBe("no-sidecar");
    expect(skill.enabledAgents).toEqual(ALL_AGENTS);
  });

  it("serializes YAML sequence descriptions as strings", async () => {
    await writeSkill({
      id: "atlassian-mcp-enforcer",
      name: "atlassian-mcp-enforcer",
      description: undefined,
      body: "# Atlassian MCP Enforcer\n",
      frontmatter: {
        description: [
          "Use when enforcing Atlassian MCP access.",
          "Use when validating Jira or Confluence tools.",
        ],
      },
      layer: "personal",
      enabledAgents: ["codex"],
    });

    const raw = await fs.readFile(
      path.join(PLEXUS_PATHS.personal, "skills", "atlassian-mcp-enforcer", "SKILL.md"),
      "utf8",
    );
    const fm = frontmatter(raw);

    expect(fm.description).toBe(
      "Use when enforcing Atlassian MCP access. Use when validating Jira or Confluence tools.",
    );
  });

  it("removes stale Plexus-managed skill symlinks during sync", async () => {
    const skillsDir = AGENT_PATHS["claude-code"].skillsDir;
    await fs.mkdir(skillsDir, { recursive: true });

    await writeSkill({
      id: "plantuml",
      name: "plantuml",
      description: "PlantUML diagrams",
      body: "# PlantUML\n",
      layer: "personal",
      enabledAgents: ["claude-code"],
    });

    const staleLink = path.join(skillsDir, "confluence-arch-design-wiki");
    const staleTarget = path.join(PLEXUS_PATHS.personal, "skills", "confluence-arch-design-wiki");
    await fs.symlink(staleTarget, staleLink, "dir");

    const externalTarget = path.join(sandbox.home, "external-skills", "external-tool");
    await fs.mkdir(externalTarget, { recursive: true });
    await fs.writeFile(path.join(externalTarget, "SKILL.md"), "# external\n", "utf8");
    const externalLink = path.join(skillsDir, "external-tool");
    await fs.symlink(externalTarget, externalLink, "dir");

    await runSync(["claude-code"]);

    await expect(fs.lstat(staleLink)).rejects.toThrow();
    await expect(fs.lstat(externalLink)).resolves.toBeTruthy();
    await expect(
      fs.readFile(path.join(skillsDir, "plantuml", "SKILL.md"), "utf8"),
    ).resolves.toContain("PlantUML diagrams");
  });

  it("removes a personal skill from the store and synced agent folders", async () => {
    const skillsDir = AGENT_PATHS["claude-code"].skillsDir;
    await fs.mkdir(skillsDir, { recursive: true });

    await writeSkill({
      id: "remove-me",
      name: "remove-me",
      description: "Temporary skill",
      body: "# Remove Me\n",
      layer: "personal",
      enabledAgents: ["claude-code"],
    });

    await runSync(["claude-code"]);
    await expect(fs.lstat(path.join(skillsDir, "remove-me"))).resolves.toBeTruthy();

    const result = await removeSkillEverywhere("remove-me");

    expect(result.ok).toBe(true);
    expect((await readSkills("personal")).map((skill) => skill.id)).not.toContain("remove-me");
    await expect(fs.lstat(path.join(skillsDir, "remove-me"))).rejects.toThrow();
  });

  it("removes a native-only skill without leaving a personal store entry", async () => {
    const skillsDir = AGENT_PATHS["claude-code"].skillsDir;
    const nativeDir = path.join(skillsDir, "native-only");
    await fs.mkdir(nativeDir, { recursive: true });
    await fs.writeFile(
      path.join(nativeDir, "SKILL.md"),
      ["---", "name: native-only", "description: Local skill", "---", "# Native Only"].join("\n"),
      "utf8",
    );

    const result = await removeSkillEverywhere("native-only");

    expect(result.ok).toBe(true);
    expect((await readSkills("personal")).map((skill) => skill.id)).not.toContain("native-only");
    await expect(fs.lstat(nativeDir)).rejects.toThrow();
  });
});

describe("symlink-safe canonical bundle removal", () => {
  async function seedExternalBundle(name: string): Promise<string> {
    const dir = path.join(sandbox.home, "external-skills", name);
    await fs.mkdir(path.join(dir, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      ["---", `name: ${name}`, `description: ${name} skill`, "---", `# ${name}`, ""].join("\n"),
      "utf8",
    );
    await fs.writeFile(path.join(dir, "keep.txt"), `${name} must survive`, "utf8");
    return dir;
  }

  it("deletes a dangling canonical symlink instead of leaving it behind", async () => {
    const linkDir = path.join(PLEXUS_PATHS.personal, "skills", "dangling");
    await fs.mkdir(path.dirname(linkDir), { recursive: true });
    await fs.symlink(path.join(sandbox.home, "external-skills", "does-not-exist"), linkDir, "dir");

    await deleteSkill("personal", "dangling");

    await expect(fs.lstat(linkDir)).rejects.toThrow();
  });

  it("removes a symlinked canonical bundle without touching the external bundle", async () => {
    const externalDir = await seedExternalBundle("linked");
    const linkDir = path.join(PLEXUS_PATHS.personal, "skills", "linked");
    await fs.mkdir(path.dirname(linkDir), { recursive: true });
    await fs.symlink(externalDir, linkDir, "dir");

    await deleteSkill("personal", "linked");

    await expect(fs.lstat(linkDir)).rejects.toThrow();
    await expect(fs.readFile(path.join(externalDir, "keep.txt"), "utf8")).resolves.toBe(
      "linked must survive",
    );
  });

  it("swaps a symlinked canonical bundle during commit without deleting its target", async () => {
    const externalDir = await seedExternalBundle("linked-commit");
    const targetDir = path.join(PLEXUS_PATHS.personal, "skills", "linked-commit");
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.symlink(externalDir, targetDir, "dir");

    const sourceDir = path.join(sandbox.home, "external-skills", "staged-source");
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, "scripts.mjs"), "console.log('new');\n", "utf8");
    const staged = await stageSkillBundle(
      {
        id: "linked-commit",
        name: "Linked Commit",
        description: "Staged replacement",
        body: "# Linked Commit\n\nNew instructions.\n",
        frontmatter: { name: "Linked Commit", description: "Staged replacement" },
        layer: "personal",
        enabledAgents: [...ALL_AGENTS],
      },
      sourceDir,
      {
        provider: "github",
        repo: "acme/linked-commit",
        ref: "main",
        commit: "a".repeat(40),
        path: "SKILL.md",
        installedAt: "2026-12-17T00:00:00.000Z",
      },
    );

    await commitStagedSkillBundle("personal", "linked-commit", staged.dir);

    const targetStat = await fs.lstat(targetDir);
    expect(targetStat.isSymbolicLink()).toBe(false);
    expect(targetStat.isDirectory()).toBe(true);
    await expect(fs.readFile(path.join(targetDir, "SKILL.md"), "utf8")).resolves.toContain(
      "New instructions.",
    );
    // The symlink target and its contents are untouched.
    await expect(fs.readFile(path.join(externalDir, "keep.txt"), "utf8")).resolves.toBe(
      "linked-commit must survive",
    );
    await expect(fs.readFile(path.join(externalDir, "SKILL.md"), "utf8")).resolves.toContain(
      "# linked-commit",
    );
  });
});
