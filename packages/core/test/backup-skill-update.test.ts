/**
 * Backup invariants for tracked skill updates:
 * - `snapshotSkillUpdate()` captures native agent MCP/skill bundles PLUS the
 *   canonical personal bundle being replaced (manifest entry `agent: null`).
 * - A missing canonical bundle throws and removes the partial snapshot so
 *   callers can abort before writing anything.
 * - The 20-snapshot ring buffer only prunes timestamped snapshots; the
 *   `_collisions` and `_legacy-residue` directories under the backup root are
 *   never touched.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setupSandbox } from "./_setup.js";

const sandbox = await setupSandbox("backup-skill-update");
const { listBackups, restoreSnapshot, snapshotSkillUpdate } = await import(
  "../src/backup/index.js"
);
const { AGENT_PATHS, PLEXUS_PATHS } = await import("../src/store/paths.js");

afterAll(() => sandbox.cleanup());

async function reset(): Promise<void> {
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
  for (const dir of [".claude", ".cursor", ".codex", ".gemini", ".qwen", ".factory", ".dsh"]) {
    await fs.rm(path.join(sandbox.home, dir), { recursive: true, force: true });
  }
  await fs.rm(path.join(sandbox.home, ".config", "opencode"), { recursive: true, force: true });
  await fs.rm(path.join(sandbox.home, ".claude.json"), { force: true });
}

beforeEach(reset);

async function seedCanonicalSkill(id: string): Promise<string> {
  const dir = path.join(PLEXUS_PATHS.personal, "skills", id);
  await fs.mkdir(path.join(dir, "scripts"), { recursive: true });
  await fs.writeFile(path.join(dir, "SKILL.md"), "# Canonical Skill v1\n", "utf8");
  await fs.writeFile(path.join(dir, "scripts", "run.sh"), "#!/bin/sh\necho canonical\n", "utf8");
  await fs.writeFile(
    path.join(dir, ".plexus.json"),
    JSON.stringify({ enabledAgents: ["claude-code"] }, null, 2),
    "utf8",
  );
  return dir;
}

async function seedNativeAgentState(skillId: string): Promise<void> {
  await fs.mkdir(path.dirname(AGENT_PATHS["claude-code"].mcpPath), { recursive: true });
  await fs.writeFile(
    AGENT_PATHS["claude-code"].mcpPath,
    JSON.stringify({ auth: "keep-me", mcpServers: { native: { command: "node" } } }, null, 2),
    "utf8",
  );
  const codexSkillDir = path.join(AGENT_PATHS.codex.skillsDir, skillId);
  await fs.mkdir(path.join(codexSkillDir, "scripts"), { recursive: true });
  await fs.writeFile(path.join(codexSkillDir, "SKILL.md"), "# Native Codex Skill\n", "utf8");
  await fs.writeFile(path.join(codexSkillDir, "scripts", "run.sh"), "echo native\n", "utf8");
}

async function snapshotDirNames(): Promise<string[]> {
  try {
    const entries = await fs.readdir(PLEXUS_PATHS.backups, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

describe("snapshotSkillUpdate", () => {
  it("captures native MCP/skill bundles plus the canonical skill bundle being replaced", async () => {
    const canonicalDir = await seedCanonicalSkill("demo-skill");
    await seedNativeAgentState("demo-skill");

    const snap = await snapshotSkillUpdate({
      skillId: "demo-skill",
      skillDir: canonicalDir,
      reason: "update skill demo-skill",
    });

    expect(path.dirname(snap.dir)).toBe(PLEXUS_PATHS.backups);
    expect(await fs.readFile(path.join(snap.dir, "_reason.txt"), "utf8")).toBe(
      "update skill demo-skill",
    );

    // Native Claude Code MCP file is snapshotted as a file entry.
    const claudeMcp = snap.entries.find(
      (entry) => entry.originalPath === AGENT_PATHS["claude-code"].mcpPath,
    );
    expect(claudeMcp).toMatchObject({
      agent: "claude-code",
      kind: "file",
      wasSymlink: false,
    });
    await expect(fs.readFile(claudeMcp!.backupPath, "utf8")).resolves.toBe(
      await fs.readFile(AGENT_PATHS["claude-code"].mcpPath, "utf8"),
    );

    // Native Codex skill bundle is snapshotted as a directory entry.
    const codexSkillDir = path.join(AGENT_PATHS.codex.skillsDir, "demo-skill");
    const codexSkill = snap.entries.find((entry) => entry.originalPath === codexSkillDir);
    expect(codexSkill).toMatchObject({
      agent: "codex",
      kind: "directory",
      wasSymlink: false,
    });
    await expect(
      fs.readFile(path.join(codexSkill!.backupPath, "scripts", "run.sh"), "utf8"),
    ).resolves.toBe("echo native\n");

    // The canonical personal bundle is stored with `agent: null` so callers can
    // tell it apart from native agent entries.
    const canonical = snap.entries.find((entry) => entry.originalPath === canonicalDir);
    expect(canonical).toMatchObject({
      agent: null,
      kind: "directory",
      wasSymlink: false,
    });
    await expect(fs.readFile(path.join(canonical!.backupPath, "SKILL.md"), "utf8")).resolves.toBe(
      "# Canonical Skill v1\n",
    );
    await expect(
      fs.readFile(path.join(canonical!.backupPath, "scripts", "run.sh"), "utf8"),
    ).resolves.toBe("#!/bin/sh\necho canonical\n");

    // The manifest on disk and listBackups() expose the same snapshot.
    const listed = (await listBackups()).find((backup) => backup.dir === snap.dir);
    expect(listed?.entries).toEqual(snap.entries);
  });

  it("snapshots and restores OpenCode command projections", async () => {
    const canonicalDir = await seedCanonicalSkill("command-skill");
    const commandsDir = AGENT_PATHS.opencode.commandsDir ?? "";
    const cachePath = path.join(PLEXUS_PATHS.commandsCache, "command-skill.md");
    const commandPath = path.join(commandsDir, "command-skill.md");
    const oldCommand = "---\ndescription: command skill\n---\n# Command v1\n";
    const newCommand = "---\ndescription: command skill\n---\n# Command v2\n";
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, oldCommand, "utf8");
    await fs.mkdir(commandsDir, { recursive: true });
    await fs.symlink(cachePath, commandPath, "file");

    const snap = await snapshotSkillUpdate({
      skillId: "command-skill",
      skillDir: canonicalDir,
      reason: "update skill command-skill",
    });

    const commandEntry = snap.entries.find((entry) => entry.originalPath === commandPath);
    expect(commandEntry).toMatchObject({
      agent: "opencode",
      kind: "file",
      wasSymlink: true,
      linkTarget: cachePath,
    });
    await expect(fs.readFile(commandEntry!.backupPath, "utf8")).resolves.toBe(oldCommand);

    // Simulate an update rewriting the projected command (the adapter rewrites
    // the cache file and re-links/replaces the native command).
    await fs.writeFile(cachePath, newCommand, "utf8");
    await fs.rm(commandPath, { force: true });
    await fs.writeFile(commandPath, newCommand, "utf8");

    const restored = await restoreSnapshot(snap.id);

    expect(restored.errors).toEqual([]);
    await expect(fs.readFile(commandPath, "utf8")).resolves.toBe(oldCommand);
  });

  it("throws and removes the partial snapshot when the canonical bundle is missing", async () => {
    await seedNativeAgentState("demo-skill");
    const missingCanonicalDir = path.join(PLEXUS_PATHS.personal, "skills", "demo-skill");

    await expect(
      snapshotSkillUpdate({
        skillId: "demo-skill",
        skillDir: missingCanonicalDir,
        reason: "update skill demo-skill",
      }),
    ).rejects.toThrow();

    // No partial snapshot directory survives the failed backup.
    await expect(snapshotDirNames()).resolves.toEqual([]);
    await expect(listBackups()).resolves.toEqual([]);
  });

  it("keeps 20 snapshots and never prunes _collisions or _legacy-residue", async () => {
    const canonicalDir = await seedCanonicalSkill("demo-skill");
    await fs.mkdir(path.join(PLEXUS_PATHS.backups, "_collisions"), { recursive: true });
    await fs.writeFile(path.join(PLEXUS_PATHS.backups, "_collisions", "keep.txt"), "keep", "utf8");
    await fs.mkdir(path.join(PLEXUS_PATHS.backups, "_legacy-residue"), { recursive: true });
    await fs.writeFile(
      path.join(PLEXUS_PATHS.backups, "_legacy-residue", "keep.txt"),
      "keep",
      "utf8",
    );
    for (let i = 1; i <= 25; i += 1) {
      const name = `2026-01-01T00-00-00-000Z-${String(i).padStart(3, "0")}`;
      const dir = path.join(PLEXUS_PATHS.backups, name);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, "manifest.json"),
        JSON.stringify({ id: name, createdAt: "2026-01-01T00:00:00.000Z", entries: [] }),
        "utf8",
      );
    }

    const snap = await snapshotSkillUpdate({
      skillId: "demo-skill",
      skillDir: canonicalDir,
      reason: "update skill demo-skill",
    });

    const dirs = await snapshotDirNames();
    const snapshots = dirs.filter((name) => /^\d{4}-\d{2}-\d{2}T/.test(name));
    expect(snapshots).toHaveLength(20);
    expect(snapshots).toContain(path.basename(snap.dir));
    // The oldest six pre-seeded snapshots are pruned; the newest 19 survive.
    for (let i = 1; i <= 6; i += 1) {
      expect(snapshots).not.toContain(`2026-01-01T00-00-00-000Z-${String(i).padStart(3, "0")}`);
    }
    for (let i = 7; i <= 25; i += 1) {
      expect(snapshots).toContain(`2026-01-01T00-00-00-000Z-${String(i).padStart(3, "0")}`);
    }
    // Non-snapshot directories under the backup root are preserved.
    await expect(
      fs.readFile(path.join(PLEXUS_PATHS.backups, "_collisions", "keep.txt"), "utf8"),
    ).resolves.toBe("keep");
    await expect(
      fs.readFile(path.join(PLEXUS_PATHS.backups, "_legacy-residue", "keep.txt"), "utf8"),
    ).resolves.toBe("keep");
  });
});
