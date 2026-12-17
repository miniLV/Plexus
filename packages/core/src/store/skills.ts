import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import type {
  AgentId,
  ConfigLayer,
  SkillDef,
  SkillSidecar,
  SkillSourceMetadata,
} from "../types.js";
import { ensureDir, pathExists, safeRemove } from "./fs-utils.js";
import { ALL_AGENTS, PLEXUS_PATHS } from "./paths.js";
import { ensureStoreScaffolding, layerRoot } from "./scaffolding.js";

function skillsRoot(layer: ConfigLayer): string {
  return path.join(layerRoot(layer), PLEXUS_PATHS.skillsDirRel);
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** Hidden sidecar file Plexus uses to persist per-skill Plexus metadata. */
export const SKILL_SIDECAR_FILE = ".plexus.json";

function stripPlexusKeys(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith("plexus_")));
}

function hasFrontmatter(parsed: { frontmatter: Record<string, unknown>; body: string }): boolean {
  return Object.keys(parsed.frontmatter).length > 0;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function descriptionValue(value: unknown): string | undefined {
  const direct = stringValue(value);
  if (direct) return direct;
  if (!Array.isArray(value)) return undefined;
  const parts = value
    .map((part) => stringValue(part))
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function parseLooseFrontmatter(raw: string): Record<string, unknown> {
  const frontmatter: Record<string, unknown> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (!key || rawValue === undefined) continue;
    const value = rawValue.trim();
    if (!value) continue;
    frontmatter[key] = value.replace(/^(['"])(.*)\1$/, "$2");
  }
  return frontmatter;
}

export function parseSkillMarkdown(raw: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const m = raw.match(FRONTMATTER_RE);
  if (!m) return { frontmatter: {}, body: raw };
  try {
    const fm = YAML.parse(m[1]) ?? {};
    return { frontmatter: fm as Record<string, unknown>, body: m[2] };
  } catch {
    return { frontmatter: parseLooseFrontmatter(m[1]), body: m[2] };
  }
}

export function serializeSkillMarkdown(skill: SkillDef): string {
  const nested = parseSkillMarkdown(skill.body);
  const nestedFrontmatter = hasFrontmatter(nested) ? nested.frontmatter : {};
  const body = hasFrontmatter(nested) ? nested.body : skill.body;
  const name =
    stringValue(skill.name) ??
    stringValue(skill.frontmatter?.name) ??
    stringValue(nestedFrontmatter.name) ??
    skill.id;
  const nestedDescription = descriptionValue(nestedFrontmatter.description);
  const description =
    nestedDescription ??
    descriptionValue(skill.description) ??
    descriptionValue(skill.frontmatter?.description) ??
    name;
  const fm: Record<string, unknown> = {
    ...nestedFrontmatter,
    ...stripPlexusKeys(skill.frontmatter ?? {}),
    name,
    description,
  };
  return `---\n${YAML.stringify(fm).trim()}\n---\n${body.trimStart()}`;
}

export async function readSkills(layer: ConfigLayer): Promise<SkillDef[]> {
  await ensureStoreScaffolding();
  const root = skillsRoot(layer);
  if (!(await pathExists(root))) return [];
  const entries = await fs.readdir(root, { withFileTypes: true });
  const skills: SkillDef[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(root, entry.name, "SKILL.md");
    if (!(await pathExists(skillFile))) continue;
    const raw = await fs.readFile(skillFile, "utf8");
    const { frontmatter, body } = parseSkillMarkdown(raw);
    const nested = parseSkillMarkdown(body);
    const nestedFrontmatter = hasFrontmatter(nested) ? nested.frontmatter : {};
    const normalizedBody = hasFrontmatter(nested) ? nested.body : body;
    const id = entry.name;
    const name = stringValue(frontmatter.name) ?? stringValue(nestedFrontmatter.name) ?? entry.name;
    const nestedDescription = descriptionValue(nestedFrontmatter.description);
    const sidecar = await readSkillSidecar(layer, entry.name);
    skills.push({
      id,
      name,
      description: nestedDescription ?? descriptionValue(frontmatter.description),
      body: normalizedBody,
      frontmatter: stripPlexusKeys({ ...nestedFrontmatter, ...frontmatter }),
      layer,
      enabledAgents: (sidecar?.enabledAgents ?? ALL_AGENTS).filter((a) => ALL_AGENTS.includes(a)),
      ...(sidecar?.source ? { source: sidecar.source } : {}),
    });
  }
  return skills;
}

function sidecarPath(layer: ConfigLayer, id: string): string {
  return path.join(skillsRoot(layer), id, SKILL_SIDECAR_FILE);
}

function parseSkillSource(value: unknown): SkillSourceMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const provider = stringValue(record.provider);
  const repo = stringValue(record.repo);
  const fingerprint = stringValue(record.fingerprint);
  if (provider !== "github" || !repo || !fingerprint) return undefined;

  const ref = stringValue(record.ref);
  const commit = stringValue(record.commit);
  const skillPath = stringValue(record.path);
  const installedAt = stringValue(record.installedAt);
  return {
    provider,
    repo,
    ...(ref ? { ref } : {}),
    ...(commit ? { commit } : {}),
    ...(skillPath ? { path: skillPath } : {}),
    ...(installedAt ? { installedAt } : {}),
    fingerprint,
  };
}

function normalizeSkillSource(source: SkillSourceMetadata): SkillSourceMetadata {
  return {
    provider: source.provider,
    repo: source.repo,
    ...(source.ref ? { ref: source.ref } : {}),
    ...(source.commit ? { commit: source.commit } : {}),
    ...(source.path ? { path: source.path } : {}),
    ...(source.installedAt ? { installedAt: source.installedAt } : {}),
    fingerprint: source.fingerprint,
  };
}

/**
 * Read the per-skill `.plexus.json` sidecar.
 *
 * Returns `undefined` when the sidecar is missing or unreadable; unknown or
 * malformed source metadata is ignored so pre-existing skills keep loading.
 */
export async function readSkillSidecar(
  layer: ConfigLayer,
  id: string,
): Promise<SkillSidecar | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(sidecarPath(layer, id), "utf8"));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;

  const record = parsed as Record<string, unknown>;
  const sidecar: SkillSidecar = {};
  if (Array.isArray(record.enabledAgents)) {
    sidecar.enabledAgents = record.enabledAgents.filter(
      (a): a is AgentId => typeof a === "string" && ALL_AGENTS.includes(a as AgentId),
    );
  }
  const source = parseSkillSource(record.source);
  if (source) sidecar.source = source;
  return sidecar;
}

function sidecarPayload(sidecar: SkillSidecar): SkillSidecar {
  const payload: SkillSidecar = {};
  if (sidecar.enabledAgents) payload.enabledAgents = sidecar.enabledAgents;
  if (sidecar.source) payload.source = normalizeSkillSource(sidecar.source);
  return payload;
}

async function writeSidecarFile(filePath: string, sidecar: SkillSidecar): Promise<void> {
  await fs.writeFile(filePath, JSON.stringify(sidecarPayload(sidecar), null, 2), "utf8");
}

/**
 * Write the per-skill `.plexus.json` sidecar. This replaces the whole sidecar;
 * callers changing only `enabledAgents` should go through `writeSkill` or
 * `writeSkillSourceMetadata` so existing `source` metadata is preserved.
 */
export async function writeSkillSidecar(
  layer: ConfigLayer,
  id: string,
  sidecar: SkillSidecar,
): Promise<void> {
  await writeSidecarFile(sidecarPath(layer, id), sidecar);
}

/**
 * Write source metadata for an existing skill while keeping `enabledAgents`.
 *
 * Used by the market install path after the canonical bundle is in place.
 */
export async function writeSkillSourceMetadata(
  layer: ConfigLayer,
  id: string,
  source: SkillSourceMetadata,
): Promise<void> {
  const existing = await readSkillSidecar(layer, id);
  await writeSkillSidecar(layer, id, {
    enabledAgents: existing?.enabledAgents ?? [...ALL_AGENTS],
    source,
  });
}

interface BundleEntry {
  path: string;
  kind: "file" | "symlink";
  data: Buffer;
}

function compareBundlePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compute a deterministic SHA-256 fingerprint of a canonical skill bundle.
 *
 * Covers every file and symlink under the bundle directory (relative paths
 * normalized to `/`, sorted) and excludes the Plexus `.plexus.json` sidecar and
 * OS noise like `.DS_Store`, so sidecar rewrites never look like bundle edits.
 * Symlinks are hashed by their link target instead of being followed.
 */
export async function computeSkillBundleFingerprint(skillDir: string): Promise<string> {
  const entries: BundleEntry[] = [];
  const pending: Array<{ dir: string; rel: string }> = [{ dir: skillDir, rel: "" }];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    const dirents = await fs.readdir(current.dir, { withFileTypes: true });
    for (const entry of dirents) {
      if (entry.name === ".DS_Store") continue;
      if (current.rel === "" && entry.name === SKILL_SIDECAR_FILE) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        pending.push({ dir: full, rel });
      } else if (entry.isSymbolicLink()) {
        entries.push({
          path: rel,
          kind: "symlink",
          data: Buffer.from(await fs.readlink(full), "utf8"),
        });
      } else if (entry.isFile()) {
        entries.push({ path: rel, kind: "file", data: await fs.readFile(full) });
      }
    }
  }

  entries.sort((a, b) => compareBundlePaths(a.path, b.path));
  const hash = createHash("sha256");
  hash.update("plexus-skill-bundle:v1\n");
  for (const entry of entries) {
    hash.update(`${entry.kind}\0${entry.path}\0${entry.data.length}\0`);
    hash.update(entry.data);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function writeSkill(skill: SkillDef): Promise<void> {
  await ensureStoreScaffolding();
  const root = skillsRoot(skill.layer);
  const dir = path.join(root, skill.id);
  await ensureDir(dir);
  await fs.writeFile(path.join(dir, "SKILL.md"), serializeSkillMarkdown(skill), "utf8");
  // Preserve existing provenance unless the caller explicitly supplies new
  // metadata, so sidecar rewrites (toggles, imports, share-all) keep it.
  const existing = await readSkillSidecar(skill.layer, skill.id);
  const source = skill.source ?? existing?.source;
  await writeSkillSidecar(skill.layer, skill.id, {
    enabledAgents: skill.enabledAgents,
    ...(source ? { source } : {}),
  });
}

export async function writeSkillBundle(skill: SkillDef, sourceDir?: string): Promise<void> {
  await writeSkill(skill);
  if (!sourceDir) return;

  const destDir = path.join(skillsRoot(skill.layer), skill.id);
  await copySkillResources(sourceDir, destDir);
}

async function copySkillResources(
  sourceDir: string,
  destDir: string,
  opts?: { strict?: boolean },
): Promise<void> {
  try {
    const [sourceReal, destReal] = await Promise.all([
      fs.realpath(sourceDir).catch(() => path.resolve(sourceDir)),
      fs.realpath(destDir).catch(() => path.resolve(destDir)),
    ]);
    if (sourceReal === destReal) return;

    const entries = await fs.readdir(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name === "SKILL.md" ||
        entry.name === ".DS_Store" ||
        entry.name === SKILL_SIDECAR_FILE
      )
        continue;
      await fs.cp(path.join(sourceDir, entry.name), path.join(destDir, entry.name), {
        recursive: true,
        force: true,
      });
    }
  } catch (err) {
    // A missing or unreadable native bundle should not block importing SKILL.md.
    // Tracked updates stage a known-good upstream tree, so they fail closed.
    if (opts?.strict) throw err;
  }
}

/** A staged replacement bundle, ready to be swapped into the canonical store. */
export interface StagedSkillBundle {
  /** Staging directory (same filesystem as the canonical store). */
  dir: string;
  /** Fingerprint of the staged canonical bundle. */
  fingerprint: string;
  /** Complete source metadata with the new fingerprint applied. */
  source: SkillSourceMetadata;
}

function skillStagingRoot(): string {
  // Staging under the Plexus-owned root keeps atomic directory renames on the
  // same filesystem as the canonical store.
  return path.join(PLEXUS_PATHS.root, ".cache", "skill-staging");
}

/**
 * Build a complete replacement skill bundle in a staging directory: serialized
 * `SKILL.md`, sibling resources from `sourceDir`, and an updated `.plexus.json`
 * sidecar carrying `enabledAgents` and source metadata (with fingerprint).
 *
 * The existing canonical bundle is untouched; call `commitStagedSkillBundle` to
 * swap the staging directory into place.
 */
export async function stageSkillBundle(
  skill: SkillDef,
  sourceDir: string,
  source: Omit<SkillSourceMetadata, "fingerprint">,
): Promise<StagedSkillBundle> {
  await ensureStoreScaffolding();
  const stagingRoot = skillStagingRoot();
  await ensureDir(stagingRoot);
  const dir = await fs.mkdtemp(path.join(stagingRoot, `${skill.id}-`));
  try {
    await fs.writeFile(path.join(dir, "SKILL.md"), serializeSkillMarkdown(skill), "utf8");
    await copySkillResources(sourceDir, dir, { strict: true });
    const fingerprint = await computeSkillBundleFingerprint(dir);
    const completeSource: SkillSourceMetadata = { ...source, fingerprint };
    await writeSidecarFile(path.join(dir, SKILL_SIDECAR_FILE), {
      enabledAgents: skill.enabledAgents,
      source: completeSource,
    });
    return { dir, fingerprint, source: completeSource };
  } catch (err) {
    await safeRemove(dir).catch(() => undefined);
    throw err;
  }
}

async function moveDirectory(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await fs.cp(from, to, { recursive: true });
    // `from` may be a symlink (for example a symlinked canonical bundle being
    // replaced), so never let recursive removal follow it.
    await safeRemove(from);
  }
}

/**
 * Atomically swap a staged bundle into `~/.config/plexus/<layer>/skills/<id>`.
 *
 * The previous canonical directory is moved aside (and removed after the swap),
 * so stale files cannot survive and a failed swap restores the previous bundle.
 */
export async function commitStagedSkillBundle(
  layer: ConfigLayer,
  id: string,
  stagedDir: string,
): Promise<void> {
  await ensureStoreScaffolding();
  const target = path.join(skillsRoot(layer), id);
  const stagingRoot = skillStagingRoot();
  await ensureDir(stagingRoot);
  const oldDir = path.join(stagingRoot, `old-${id}-${randomUUID()}`);

  let hadOld = false;
  try {
    await fs.lstat(target);
    hadOld = true;
  } catch {
    // No existing bundle at the target.
  }

  if (hadOld) {
    try {
      await moveDirectory(target, oldDir);
    } catch (err) {
      await safeRemove(stagedDir).catch(() => undefined);
      throw err;
    }
  }

  try {
    await moveDirectory(stagedDir, target);
  } catch (err) {
    if (hadOld) {
      await moveDirectory(oldDir, target).catch(() => undefined);
    }
    await safeRemove(stagedDir).catch(() => undefined);
    throw err;
  }

  if (hadOld) {
    // `oldDir` is the previous canonical bundle; if it was a symlink, only the
    // link is removed and its target is left untouched.
    await safeRemove(oldDir).catch(() => undefined);
  }
}

export async function deleteSkill(layer: ConfigLayer, skillId: string): Promise<void> {
  const dir = path.join(skillsRoot(layer), skillId);
  await safeRemove(dir);
}

export async function readAllSkills(): Promise<SkillDef[]> {
  const [team, personal] = await Promise.all([readSkills("team"), readSkills("personal")]);
  return [...team, ...personal];
}

/** Resolve the on-disk source directory for a single skill (used by sync). */
export function resolveSkillSourceDir(layer: ConfigLayer, skillId: string): string {
  return path.join(skillsRoot(layer), skillId);
}
