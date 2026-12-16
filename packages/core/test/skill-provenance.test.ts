import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setupSandbox } from "./_setup.js";

const sandbox = await setupSandbox("skill-provenance");
const {
  computeSkillBundleFingerprint,
  readSkillSidecar,
  readSkills,
  writeSkill,
  writeSkillSourceMetadata,
} = await import("../src/store/skills.js");
const { toggleSkillAgent } = await import("../src/effective/index.js");
const { runSync } = await import("../src/sync/index.js");
const { AGENT_PATHS, ALL_AGENTS, PLEXUS_PATHS } = await import("../src/store/paths.js");

afterAll(() => sandbox.cleanup());

beforeEach(async () => {
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
  await fs.rm(path.join(sandbox.home, ".claude"), { recursive: true, force: true });
});

async function writeManualSkill(id: string, sidecar?: string): Promise<string> {
  const dir = path.join(PLEXUS_PATHS.personal, "skills", id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    ["---", `name: ${id}`, `description: ${id} skill`, "---", `# ${id}`, ""].join("\n"),
    "utf8",
  );
  if (sidecar !== undefined) {
    await fs.writeFile(path.join(dir, ".plexus.json"), sidecar, "utf8");
  }
  return dir;
}

const SOURCE = {
  provider: "github" as const,
  repo: "acme/demo-skill",
  ref: "main",
  commit: "0123456789abcdef0123456789abcdef01234567",
  path: "skills/demo/SKILL.md",
  installedAt: "2026-12-16T00:00:00.000Z",
  fingerprint: "f".repeat(64),
};

describe("skill source metadata sidecar", () => {
  it("persists source metadata in .plexus.json and round-trips it through readSkills", async () => {
    await writeSkill({
      id: "demo",
      name: "demo",
      description: "Demo skill",
      body: "# Demo\n",
      layer: "personal",
      enabledAgents: ["codex"],
      source: SOURCE,
    });

    const skillDir = path.join(PLEXUS_PATHS.personal, "skills", "demo");
    const raw = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
    expect(raw).toContain("name: demo");
    expect(raw).not.toContain("acme/demo-skill");
    expect(raw).not.toContain("fingerprint");
    expect(raw).not.toContain("plexus_");

    const sidecar = JSON.parse(await fs.readFile(path.join(skillDir, ".plexus.json"), "utf8")) as {
      enabledAgents: string[];
      source: typeof SOURCE;
    };
    expect(sidecar.enabledAgents).toEqual(["codex"]);
    expect(sidecar.source).toEqual(SOURCE);

    const [skill] = await readSkills("personal");
    expect(skill.source).toEqual(SOURCE);
    expect(skill.enabledAgents).toEqual(["codex"]);
  });

  it("preserves source metadata when enabledAgents changes", async () => {
    await writeSkill({
      id: "demo",
      name: "demo",
      description: "Demo skill",
      body: "# Demo\n",
      layer: "personal",
      enabledAgents: ["codex"],
      source: SOURCE,
    });

    await toggleSkillAgent({ id: "demo", agent: "claude-code", enabled: true });
    let sidecar = await readSkillSidecar("personal", "demo");
    expect(sidecar?.enabledAgents).toEqual(["codex", "claude-code"]);
    expect(sidecar?.source).toEqual(SOURCE);

    await toggleSkillAgent({ id: "demo", agent: "codex", enabled: false });
    sidecar = await readSkillSidecar("personal", "demo");
    expect(sidecar?.enabledAgents).toEqual(["claude-code"]);
    expect(sidecar?.source).toEqual(SOURCE);

    const [skill] = await readSkills("personal");
    expect(skill.source).toEqual(SOURCE);
  });

  it("keeps existing provenance when a rewrite omits source", async () => {
    await writeSkill({
      id: "demo",
      name: "demo",
      description: "Demo skill",
      body: "# Demo\n",
      layer: "personal",
      enabledAgents: ["codex"],
      source: SOURCE,
    });

    const [row] = await readSkills("personal");
    await writeSkill({
      ...row,
      layer: "personal",
      enabledAgents: ["claude-code"],
      source: undefined,
    });

    const sidecar = await readSkillSidecar("personal", "demo");
    expect(sidecar?.enabledAgents).toEqual(["claude-code"]);
    expect(sidecar?.source).toEqual(SOURCE);
  });

  it("writes source metadata without clobbering enabledAgents", async () => {
    await writeSkill({
      id: "demo",
      name: "demo",
      description: "Demo skill",
      body: "# Demo\n",
      layer: "personal",
      enabledAgents: ["codex"],
    });

    await writeSkillSourceMetadata("personal", "demo", SOURCE);
    expect(await readSkillSidecar("personal", "demo")).toEqual({
      enabledAgents: ["codex"],
      source: SOURCE,
    });

    const updated = {
      ...SOURCE,
      commit: "a".repeat(40),
      fingerprint: "e".repeat(64),
      installedAt: "2026-12-17T00:00:00.000Z",
    };
    await writeSkillSourceMetadata("personal", "demo", updated);
    expect(await readSkillSidecar("personal", "demo")).toEqual({
      enabledAgents: ["codex"],
      source: updated,
    });
    expect((await readSkills("personal"))[0]?.source).toEqual(updated);
  });

  it("loads pre-existing skills that have no source metadata", async () => {
    await writeManualSkill("legacy", JSON.stringify({ enabledAgents: ["codex"] }));

    const [skill] = await readSkills("personal");
    expect(skill.id).toBe("legacy");
    expect(skill.enabledAgents).toEqual(["codex"]);
    expect(skill.source).toBeUndefined();
    expect(await readSkillSidecar("personal", "legacy")).toEqual({ enabledAgents: ["codex"] });
  });

  it("loads manual skills without a sidecar and team-layer skills without source", async () => {
    await writeManualSkill("manual");
    const teamDir = path.join(PLEXUS_PATHS.team, "skills", "team-skill");
    await fs.mkdir(teamDir, { recursive: true });
    await fs.writeFile(
      path.join(teamDir, "SKILL.md"),
      "---\nname: team-skill\ndescription: Team skill\n---\n# Team\n",
      "utf8",
    );

    const [manual] = await readSkills("personal");
    expect(manual.enabledAgents).toEqual(ALL_AGENTS);
    expect(manual.source).toBeUndefined();

    const [team] = await readSkills("team");
    expect(team.id).toBe("team-skill");
    expect(team.enabledAgents).toEqual(ALL_AGENTS);
    expect(team.source).toBeUndefined();
  });

  it("loads a source-only sidecar and defaults enabledAgents to ALL_AGENTS", async () => {
    await writeManualSkill("source-only", JSON.stringify({ source: SOURCE }));

    const [skill] = await readSkills("personal");
    expect(skill.enabledAgents).toEqual(ALL_AGENTS);
    expect(skill.source).toEqual(SOURCE);
  });

  it("ignores malformed source metadata instead of failing to load the skill", async () => {
    await writeManualSkill(
      "broken",
      JSON.stringify({
        enabledAgents: ["codex"],
        source: { provider: "github", repo: "acme/demo-skill" },
      }),
    );

    const [skill] = await readSkills("personal");
    expect(skill.enabledAgents).toEqual(["codex"]);
    expect(skill.source).toBeUndefined();
    expect(await readSkillSidecar("personal", "broken")).toEqual({ enabledAgents: ["codex"] });
  });

  describe("bundle fingerprint", () => {
    async function writeBundle(
      dir: string,
      files: Record<string, string>,
      opts: { reverse?: boolean } = {},
    ): Promise<void> {
      const entries = Object.entries(files);
      if (opts.reverse) entries.reverse();
      for (const [rel, content] of entries) {
        const full = path.join(dir, rel);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, content, "utf8");
      }
    }

    const BASE_FILES = {
      "SKILL.md": "---\nname: demo\ndescription: Demo skill\n---\n# Demo\n",
      "scripts/run.sh": "#!/bin/bash\necho hi\n",
      "references/guide.md": "# Guide\n",
    };

    it("is deterministic for identical bundles and excludes the sidecar", async () => {
      const dirA = path.join(sandbox.home, "bundles", "a");
      const dirB = path.join(sandbox.home, "bundles", "b");
      await writeBundle(dirA, BASE_FILES);
      await writeBundle(dirB, BASE_FILES, { reverse: true });
      await fs.writeFile(path.join(dirA, ".plexus.json"), '{"enabledAgents":["codex"]}', "utf8");
      await fs.writeFile(
        path.join(dirB, ".plexus.json"),
        '{"enabledAgents":["codex"],"source":{"provider":"github"}}',
        "utf8",
      );
      await fs.mkdir(path.join(dirA, "empty-dir"), { recursive: true });

      const first = await computeSkillBundleFingerprint(dirA);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(await computeSkillBundleFingerprint(dirA)).toBe(first);
      expect(await computeSkillBundleFingerprint(dirB)).toBe(first);

      await fs.writeFile(path.join(dirA, ".plexus.json"), '{"enabledAgents":[]}', "utf8");
      await fs.writeFile(path.join(dirA, ".DS_Store"), "noise", "utf8");
      expect(await computeSkillBundleFingerprint(dirA)).toBe(first);
    });

    it("changes when SKILL.md or bundled resources change", async () => {
      const dir = path.join(sandbox.home, "bundles", "changing");
      await writeBundle(dir, BASE_FILES);
      const base = await computeSkillBundleFingerprint(dir);

      await fs.appendFile(path.join(dir, "SKILL.md"), "\nMore instructions.\n", "utf8");
      const editedSkill = await computeSkillBundleFingerprint(dir);
      expect(editedSkill).not.toBe(base);

      await fs.writeFile(path.join(dir, "references", "extra.md"), "# Extra\n", "utf8");
      const addedResource = await computeSkillBundleFingerprint(dir);
      expect(addedResource).not.toBe(editedSkill);

      await fs.appendFile(path.join(dir, "scripts", "run.sh"), "echo more\n", "utf8");
      const editedResource = await computeSkillBundleFingerprint(dir);
      expect(editedResource).not.toBe(addedResource);

      await fs.rm(path.join(dir, "scripts", "run.sh"));
      const removedResource = await computeSkillBundleFingerprint(dir);
      expect(removedResource).not.toBe(editedResource);
    });
  });

  it("syncs a skill without source metadata and keeps its SKILL.md clean", async () => {
    const skillsDir = AGENT_PATHS["claude-code"].skillsDir;
    await fs.mkdir(skillsDir, { recursive: true });
    await writeSkill({
      id: "plain",
      name: "plain",
      description: "Plain skill",
      body: "# Plain\n",
      layer: "personal",
      enabledAgents: ["claude-code"],
    });

    await runSync(["claude-code"]);

    const synced = await fs.readFile(path.join(skillsDir, "plain", "SKILL.md"), "utf8");
    expect(synced).toContain("Plain skill");
    expect(synced).not.toContain("plexus_");
    expect(synced).not.toContain("fingerprint");
  });
});
