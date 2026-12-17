import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureDir } from "../store/fs-utils.js";
import { ALL_AGENTS } from "../store/paths.js";
import {
  computeSkillBundleFingerprint,
  resolveSkillSourceDir,
  writeSkillBundle,
  writeSkillSourceMetadata,
} from "../store/skills.js";
import { runSync } from "../sync/index.js";
import type { SkillDef, SkillSourceMetadata } from "../types.js";
import { parseSkillFile } from "./skill-file.js";
import {
  type RepoMeta,
  assertBundleContained,
  downloadRepoTarball,
  extractRepoArchive,
  fetchRepoMeta,
  parseRepoRef,
  resolveCommitSha,
  resolveContainedPath,
} from "./source.js";

export interface InstallMarketResult {
  ok: boolean;
  /** The full repo reference ("owner/repo"). */
  repo?: string;
  /** Skill id written into the personal store. */
  id?: string;
  /** Display name resolved from SKILL.md frontmatter. */
  name?: string;
  /** Set when the same skill id already existed and was overwritten. */
  updated?: boolean;
  /** Set when the download/install failed. */
  error?: string;
  /** Backup snapshot dir produced by the post-install sync, if any. */
  backup?: string;
}

/** Turn a GitHub repo name into a folder-safe skill id. */
export function repoToSkillId(repo: string): string {
  return (
    repo
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || repo.toLowerCase()
  );
}

/** Recursively locate SKILL.md files under `dir` (shallowest first). */
async function findSkillFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string, depth: number) {
    if (depth > 6) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.name === "SKILL.md") {
        found.push(full);
      }
    }
  }
  await walk(dir, 0);
  return found;
}

/**
 * Download a skill repo from GitHub and install it into the Plexus personal
 * store as a single skill, then sync it to enabled agents.
 *
 * A skill repo is expected to carry one `SKILL.md` — either at the repo root,
 * or as the only `SKILL.md` in the tree. Bundled resources (scripts/,
 * references/, assets/, …) sitting next to that `SKILL.md` are copied along.
 */
export async function installMarketSkill(ref: string): Promise<InstallMarketResult> {
  const parsed = parseRepoRef(ref);
  if (!parsed) {
    return { ok: false, error: `Invalid repo reference "${ref}". Use "owner/repo".` };
  }
  const { owner, repo } = parsed;

  let meta: RepoMeta;
  try {
    meta = await fetchRepoMeta(owner, repo);
  } catch (err) {
    return { ok: false, repo: `${owner}/${repo}`, error: (err as Error).message };
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-market-"));
  const extractDir = path.join(tmpRoot, "repo");
  const tarball = path.join(tmpRoot, "repo.tar.gz");

  try {
    await ensureDir(extractDir);
    await downloadRepoTarball(owner, repo, meta.default_branch, tarball);
    // Resolve the commit alongside extraction (after the download, so a commit
    // API hiccup never blocks the tarball). Best-effort; `ref` is still stored.
    const commitPromise = resolveCommitSha(owner, repo, meta.default_branch);
    await extractRepoArchive(tarball, extractDir);
    const commit = await commitPromise;

    const skillFiles = await findSkillFiles(extractDir);
    if (skillFiles.length === 0) {
      return {
        ok: false,
        repo: `${owner}/${repo}`,
        error: `No SKILL.md found in ${owner}/${repo}. It may be a multi-skill collection or not a skill repo.`,
      };
    }

    // Prefer a root SKILL.md; otherwise the shallowest single file.
    const rootSkill = path.join(extractDir, "SKILL.md");
    const chosen = skillFiles.includes(rootSkill)
      ? rootSkill
      : skillFiles.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length)[0];

    const relativeSkillPath = path.relative(extractDir, chosen).split(path.sep).join("/");
    let chosenStat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      chosenStat = await fs.lstat(chosen);
    } catch {
      return {
        ok: false,
        repo: `${owner}/${repo}`,
        error: `SKILL.md was not found at "${relativeSkillPath}" in ${owner}/${repo}.`,
      };
    }
    if (!chosenStat.isFile()) {
      return {
        ok: false,
        repo: `${owner}/${repo}`,
        error: `SKILL.md at "${relativeSkillPath}" in ${owner}/${repo} is not a regular file.`,
      };
    }

    // Containment: a tarball can smuggle symlinks that make the selected
    // SKILL.md or its sibling resources resolve outside the extraction root.
    // Assert the real paths stay inside before reading or copying anything.
    const extractRoot = await fs.realpath(extractDir);
    let realChosen: string;
    let realSkillDir: string;
    try {
      realChosen = await resolveContainedPath(extractRoot, chosen, relativeSkillPath);
      realSkillDir = path.dirname(realChosen);
      await resolveContainedPath(extractRoot, realSkillDir, relativeSkillPath);
      await assertBundleContained(realSkillDir, extractRoot, relativeSkillPath);
    } catch (err) {
      return { ok: false, repo: `${owner}/${repo}`, error: (err as Error).message };
    }

    const raw = await fs.readFile(realChosen, "utf8");
    const parsedSkill = parseSkillFile(raw);
    if ("error" in parsedSkill) {
      return {
        ok: false,
        repo: `${owner}/${repo}`,
        error: `SKILL.md at "${relativeSkillPath}" in ${owner}/${repo} is invalid: ${parsedSkill.error}.`,
      };
    }

    const { frontmatter, body, name, description } = parsedSkill;
    const id = repoToSkillId(repo);

    const skill: SkillDef = {
      id,
      name,
      description,
      body,
      frontmatter,
      layer: "personal",
      enabledAgents: [...ALL_AGENTS],
    };

    // writeSkillBundle copies SKILL.md plus sibling resources into the store.
    await writeSkillBundle(skill, realSkillDir);

    // Record provenance after the canonical bundle is in place so the
    // fingerprint covers exactly what the store holds.
    const fingerprint = await computeSkillBundleFingerprint(resolveSkillSourceDir("personal", id));
    const source: SkillSourceMetadata = {
      provider: "github",
      repo: meta.full_name || `${owner}/${repo}`,
      ref: meta.default_branch,
      ...(commit ? { commit } : {}),
      path: relativeSkillPath,
      installedAt: new Date().toISOString(),
      fingerprint,
    };
    await writeSkillSourceMetadata("personal", id, source);

    const backup = await runSync()
      .then((r) => r.backup)
      .catch(() => undefined);

    return {
      ok: true,
      repo: `${owner}/${repo}`,
      id,
      name,
      backup,
    };
  } catch (err) {
    return { ok: false, repo: `${owner}/${repo}`, error: (err as Error).message };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
