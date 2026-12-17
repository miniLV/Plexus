import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type BackupSnapshot, snapshotSkillUpdate } from "../backup/index.js";
import { safeRemove } from "../store/fs-utils.js";
import {
  type StagedSkillBundle,
  commitStagedSkillBundle,
  computeSkillBundleFingerprint,
  readSkills,
  resolveSkillSourceDir,
  stageSkillBundle,
} from "../store/skills.js";
import { runSync } from "../sync/index.js";
import type { SkillDef, SkillSourceMetadata, SyncResult } from "../types.js";
import { GitHubApiError } from "./github.js";
import { parseSkillFile } from "./skill-file.js";
import {
  assertBundleContained,
  downloadRepoTarball,
  extractRepoArchive,
  fetchRepoMeta,
  parseRepoRef,
  requireCommitSha,
  resolveContainedPath,
} from "./source.js";

export type SkillUpdateStatus =
  | "up-to-date"
  | "update-available"
  | "modified"
  | "no-source"
  | "error";

export type SkillUpdateErrorCode =
  | "not-found"
  | "no-source"
  | "local-modified"
  | "invalid-source"
  | "source-not-found"
  | "missing-skill-file"
  | "invalid-skill-file"
  | "upstream-error"
  | "store-error"
  | "sync-failed";

/**
 * Result of checking one personal-store skill for upstream updates and local
 * edits. `status` is the single headline state; the boolean flags stay
 * truthful even when another condition takes precedence (for example a locally
 * modified skill whose upstream also changed reports `modified` with
 * `updateAvailable: true`).
 */
export interface SkillUpdateCheck {
  id: string;
  name: string;
  status: SkillUpdateStatus;
  /** True when the skill has recorded source metadata. */
  tracked: boolean;
  localModified: boolean;
  updateAvailable: boolean;
  source?: SkillSourceMetadata;
  /** Fingerprint of the current canonical bundle, when it could be read. */
  currentFingerprint?: string;
  /** Fingerprint recorded in source metadata at install/update time. */
  installedFingerprint?: string;
  /** Commit recorded in source metadata at install/update time. */
  installedCommit?: string;
  /** Commit resolved for the tracked ref on GitHub. */
  upstreamCommit?: string;
  /** Ref that was resolved upstream (recorded ref or repo default branch). */
  upstreamRef?: string;
  /** Machine-readable reason when `status === "error"`. */
  code?: SkillUpdateErrorCode;
  /** Human-readable error when `status === "error"`. */
  error?: string;
  checkedAt: string;
}

export interface SkillUpdateCheckReport {
  checkedAt: string;
  skills: SkillUpdateCheck[];
}

export interface ApplySkillUpdateOptions {
  id: string;
  /**
   * Replace local modifications with the upstream bundle. Without `force`, a
   * locally edited skill is never overwritten.
   */
  force?: boolean;
}

export interface ApplySkillUpdateResult {
  ok: boolean;
  id: string;
  /** True when the canonical bundle was replaced (even if a later agent sync failed). */
  updated: boolean;
  source?: SkillSourceMetadata;
  previousFingerprint?: string;
  fingerprint?: string;
  commit?: string;
  /** Snapshot directory holding the previous canonical bundle and agent files. */
  backup?: string;
  /** Per-agent results from the store -> agents sync fan-out. */
  results?: SyncResult[];
  code?: SkillUpdateErrorCode;
  error?: string;
}

export interface SkillUpdateSkip {
  id: string;
  name: string;
  reason: "no-source" | "local-modified";
  message: string;
}

export interface ApplySkillUpdatesOptions {
  /**
   * Explicit CLI escape hatch: overwrite every locally modified skill.
   * Browser/API callers should pass `forceIds` instead so only the skills whose
   * modifications were explicitly confirmed can be replaced.
   */
  force?: boolean;
  /**
   * Skill ids whose local modifications were explicitly confirmed for
   * replacement. Any other locally modified skill stays protected, including
   * one that looked clean at check time and was edited before the batch ran.
   */
  forceIds?: string[];
}

export interface ApplySkillUpdatesResult {
  ok: boolean;
  updated: number;
  unchanged: number;
  failed: number;
  results: ApplySkillUpdateResult[];
  skipped: SkillUpdateSkip[];
}

interface ResolvedUpstream {
  owner: string;
  repo: string;
  ref: string;
  commit: string;
}

/** Internal error carrying the update workflow error code. */
class UpstreamError extends Error {
  readonly code: SkillUpdateErrorCode;

  constructor(code: SkillUpdateErrorCode, message: string) {
    super(message);
    this.name = "UpstreamError";
    this.code = code;
  }
}

function githubErrorStatus(err: unknown): number | undefined {
  if (err instanceof GitHubApiError) return err.status;
  return undefined;
}

function repoNotFoundMessage(repo: string): string {
  return `Source repository "${repo}" was not found on GitHub. It may have been deleted, renamed, or made private.`;
}

function wrapUpstreamError(err: unknown, repo: string): UpstreamError {
  if (err instanceof UpstreamError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new UpstreamError("upstream-error", `Could not check ${repo}: ${message}`);
}

/**
 * Resolve the upstream commit for a skill's recorded source. Uses the recorded
 * ref when present, otherwise the repo default branch. GitHub 404s are
 * disambiguated between a missing repo and a missing ref.
 */
async function resolveUpstream(source: SkillSourceMetadata): Promise<ResolvedUpstream> {
  const parsed = parseRepoRef(source.repo);
  if (!parsed) {
    throw new UpstreamError(
      "invalid-source",
      `Recorded source repository "${source.repo}" is not a valid "owner/repo" reference.`,
    );
  }
  const { owner, repo } = parsed;

  let ref = source.ref?.trim();
  if (!ref) {
    try {
      const meta = await fetchRepoMeta(owner, repo);
      ref = meta.default_branch?.trim();
      if (!ref) {
        throw new UpstreamError(
          "upstream-error",
          `GitHub returned no default branch for source repository "${source.repo}".`,
        );
      }
    } catch (err) {
      if (githubErrorStatus(err) === 404) {
        throw new UpstreamError("source-not-found", repoNotFoundMessage(source.repo));
      }
      throw wrapUpstreamError(err, source.repo);
    }
  }

  try {
    const commit = await requireCommitSha(owner, repo, ref);
    return { owner, repo, ref, commit };
  } catch (err) {
    if (githubErrorStatus(err) === 404) {
      // The commit lookup 404s for both a deleted repo and a missing ref.
      try {
        await fetchRepoMeta(owner, repo);
      } catch (metaErr) {
        if (githubErrorStatus(metaErr) === 404) {
          throw new UpstreamError("source-not-found", repoNotFoundMessage(source.repo));
        }
        throw wrapUpstreamError(metaErr, source.repo);
      }
      throw new UpstreamError(
        "source-not-found",
        `Could not resolve ref "${ref}" in source repository "${source.repo}". The branch or tag may have been deleted.`,
      );
    }
    throw wrapUpstreamError(err, source.repo);
  }
}

function validateRecordedSkillPath(
  recorded: string | undefined,
  skillId: string,
): { ok: true; relativePath: string } | { ok: false; error: string } {
  const raw = recorded?.trim();
  if (!raw) {
    return {
      ok: false,
      error: `Skill "${skillId}" has no recorded source path. Reinstall it from the Skill Market to enable updates.`,
    };
  }
  const normalized = raw.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) {
    return {
      ok: false,
      error: `Recorded source path "${raw}" must be relative to the repository root.`,
    };
  }
  const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
  if (segments.includes("..") || segments.length === 0) {
    return {
      ok: false,
      error: `Recorded source path "${raw}" escapes the repository root.`,
    };
  }
  const relativePath = segments.join("/");
  if (segments.at(-1) !== "SKILL.md") {
    return {
      ok: false,
      error: `Recorded source path "${raw}" does not point to a SKILL.md file.`,
    };
  }
  return { ok: true, relativePath };
}

async function fingerprintCanonical(
  skill: SkillDef,
): Promise<{ fingerprint?: string; error?: string }> {
  try {
    return {
      fingerprint: await computeSkillBundleFingerprint(
        resolveSkillSourceDir(skill.layer, skill.id),
      ),
    };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

interface SkillEvaluation {
  skill: SkillDef;
  check: SkillUpdateCheck;
  upstream?: ResolvedUpstream;
}

async function evaluateSkill(skill: SkillDef): Promise<SkillEvaluation> {
  const checkedAt = new Date().toISOString();
  const base: SkillUpdateCheck = {
    id: skill.id,
    name: skill.name,
    status: "no-source",
    tracked: false,
    localModified: false,
    updateAvailable: false,
    checkedAt,
  };

  const source = skill.source;
  if (!source) return { skill, check: base };

  const withSource: SkillUpdateCheck = {
    ...base,
    status: "up-to-date",
    tracked: true,
    source,
    installedFingerprint: source.fingerprint,
    installedCommit: source.commit,
  };

  const local = await fingerprintCanonical(skill);
  if (local.error || !local.fingerprint) {
    return {
      skill,
      check: {
        ...withSource,
        status: "error",
        code: "store-error",
        error: `Could not read the canonical bundle for "${skill.id}": ${local.error ?? "unknown error"}`,
      },
    };
  }

  const currentFingerprint = local.fingerprint;
  const localModified = currentFingerprint !== source.fingerprint;
  const localCheck: SkillUpdateCheck = { ...withSource, currentFingerprint, localModified };

  const pathCheck = validateRecordedSkillPath(source.path, skill.id);
  if (!pathCheck.ok) {
    return {
      skill,
      check: { ...localCheck, status: "error", code: "invalid-source", error: pathCheck.error },
    };
  }

  try {
    const upstream = await resolveUpstream(source);
    let updateAvailable: boolean;
    if (source.commit) {
      updateAvailable = source.commit !== upstream.commit;
    } else {
      // Install records the commit best-effort. Without it, compare the staged
      // upstream bundle with the installed fingerprint instead of assuming a
      // clean skill has an update merely because commit metadata is missing.
      const prepared = await prepareUpstreamBundle(
        skill,
        source,
        upstream,
        pathCheck.relativePath,
        currentFingerprint,
      );
      if (!prepared.ok) {
        return {
          skill,
          check: {
            ...localCheck,
            status: "error",
            code: prepared.code ?? "upstream-error",
            error: prepared.error ?? `Could not check "${skill.id}" for updates.`,
          },
        };
      }
      try {
        updateAvailable = prepared.staged.fingerprint !== source.fingerprint;
      } finally {
        await prepared.cleanup();
      }
    }
    const status: SkillUpdateStatus = localModified
      ? "modified"
      : updateAvailable
        ? "update-available"
        : "up-to-date";
    return {
      skill,
      upstream,
      check: {
        ...localCheck,
        status,
        updateAvailable,
        upstreamCommit: upstream.commit,
        upstreamRef: upstream.ref,
      },
    };
  } catch (err) {
    const upstreamError = wrapUpstreamError(err, source.repo);
    return {
      skill,
      check: {
        ...localCheck,
        status: "error",
        code: upstreamError.code,
        error: upstreamError.message,
      },
    };
  }
}

/** Check one skill in the personal Plexus store for a newer upstream revision and local edits. */
export async function checkSkillUpdate(id: string): Promise<SkillUpdateCheck> {
  const skills = await readSkills("personal");
  const skill = skills.find((entry) => entry.id === id);
  if (!skill) {
    return {
      id,
      name: id,
      status: "error",
      tracked: false,
      localModified: false,
      updateAvailable: false,
      code: "not-found",
      error: `Skill "${id}" was not found in the Plexus personal store.`,
      checkedAt: new Date().toISOString(),
    };
  }
  return (await evaluateSkill(skill)).check;
}

/**
 * Check every skill in the personal Plexus store.
 *
 * Untracked skills are included with `status: "no-source"` so callers can
 * explain why they cannot be updated.
 */
export async function checkSkillUpdates(): Promise<SkillUpdateCheckReport> {
  const skills = (await readSkills("personal")).sort((a, b) => a.id.localeCompare(b.id));
  const checks = await Promise.all(skills.map(async (skill) => (await evaluateSkill(skill)).check));
  return { checkedAt: new Date().toISOString(), skills: checks };
}

function localModifiedMessage(id: string): string {
  return `Skill "${id}" has local modifications and was not overwritten. Pass force to replace local changes with the upstream revision.`;
}

type LocalBundleState =
  | { status: "clean"; fingerprint: string }
  | { status: "modified"; fingerprint: string }
  | { status: "error"; error: string };

/** Compare a skill's on-disk bundle with the fingerprint recorded at install/update time. */
async function inspectLocalBundle(
  skill: SkillDef,
  expectedFingerprint: string,
): Promise<LocalBundleState> {
  const local = await fingerprintCanonical(skill);
  if (local.error || !local.fingerprint) {
    return {
      status: "error",
      error: `Could not read the canonical bundle for "${skill.id}": ${local.error ?? "unknown error"}`,
    };
  }
  if (local.fingerprint !== expectedFingerprint) {
    return { status: "modified", fingerprint: local.fingerprint };
  }
  return { status: "clean", fingerprint: local.fingerprint };
}

type FailedSkillUpdateResult = ApplySkillUpdateResult & { ok: false };

function failureResult(
  id: string,
  code: SkillUpdateErrorCode,
  error: string,
  extra?: Partial<Omit<ApplySkillUpdateResult, "ok" | "id">>,
): FailedSkillUpdateResult {
  return { ok: false, id, updated: false, ...extra, code, error };
}

function resolveExtractedSkillPath(extractDir: string, relativePath: string): string | null {
  const candidate = path.resolve(extractDir, ...relativePath.split("/"));
  const rel = path.relative(extractDir, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return candidate;
}

interface PreparedUpstream {
  ok: true;
  staged: StagedSkillBundle;
  cleanup: () => Promise<void>;
}

/**
 * Download the upstream revision, validate the recorded SKILL.md and stage a
 * replacement bundle without touching the canonical store.
 *
 * Shared by update checks (when no install commit was recorded, so upstream
 * content must be compared against the installed fingerprint) and apply. The
 * returned `cleanup()` removes the temp extraction and any staged bundle.
 */
async function prepareUpstreamBundle(
  skill: SkillDef,
  source: SkillSourceMetadata,
  upstream: ResolvedUpstream,
  relativePath: string,
  currentFingerprint: string | undefined,
): Promise<PreparedUpstream | FailedSkillUpdateResult> {
  const fail = (code: SkillUpdateErrorCode, error: string): FailedSkillUpdateResult =>
    failureResult(skill.id, code, error, { previousFingerprint: currentFingerprint });

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-skill-update-"));
  let staged: StagedSkillBundle | undefined;
  const cleanup = async (): Promise<void> => {
    if (staged) await safeRemove(staged.dir).catch(() => undefined);
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    const tarball = path.join(tmpRoot, "repo.tar.gz");
    const extractDir = path.join(tmpRoot, "repo");
    try {
      await fs.mkdir(extractDir, { recursive: true });
      await downloadRepoTarball(upstream.owner, upstream.repo, upstream.commit, tarball);
      await extractRepoArchive(tarball, extractDir);
    } catch (err) {
      await cleanup();
      return fail(
        "upstream-error",
        `Could not download ${source.repo}@${upstream.commit}: ${(err as Error).message}`,
      );
    }

    const candidate = resolveExtractedSkillPath(extractDir, relativePath);
    if (!candidate) {
      await cleanup();
      return fail(
        "invalid-source",
        `Recorded source path "${relativePath}" escapes the downloaded repository.`,
      );
    }

    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(candidate);
    } catch {
      await cleanup();
      return fail(
        "missing-skill-file",
        `SKILL.md was not found at "${relativePath}" in ${source.repo}@${upstream.commit}.`,
      );
    }
    if (!stat.isFile()) {
      await cleanup();
      return fail(
        "missing-skill-file",
        `Recorded source path "${relativePath}" in ${source.repo}@${upstream.commit} is not a regular SKILL.md file.`,
      );
    }

    // The lexical check above is not enough: a tarball can contain a
    // symlinked parent directory, so the selected file or its sibling
    // resources may resolve outside the extracted tree.
    let realCandidate: string;
    let realSkillDir: string;
    try {
      const extractRoot = await fs.realpath(extractDir);
      realCandidate = await resolveContainedPath(extractRoot, candidate, relativePath);
      realSkillDir = path.dirname(realCandidate);
      await resolveContainedPath(extractRoot, realSkillDir, relativePath);
      await assertBundleContained(realSkillDir, extractRoot, relativePath);
    } catch (err) {
      await cleanup();
      return fail("invalid-source", (err as Error).message);
    }

    let raw: string;
    try {
      raw = await fs.readFile(realCandidate, "utf8");
    } catch (err) {
      await cleanup();
      return fail(
        "missing-skill-file",
        `Could not read SKILL.md at "${relativePath}" in ${source.repo}@${upstream.commit}: ${(err as Error).message}`,
      );
    }

    const parsed = parseSkillFile(raw);
    if ("error" in parsed) {
      await cleanup();
      return fail(
        "invalid-skill-file",
        `SKILL.md at "${relativePath}" in ${source.repo}@${upstream.commit} is invalid: ${parsed.error}.`,
      );
    }

    const nextSkill: SkillDef = {
      id: skill.id,
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
      frontmatter: parsed.frontmatter,
      layer: "personal",
      // Preserve the user's per-agent enablement while replacing the bundle.
      enabledAgents: skill.enabledAgents,
    };
    const baseSource: Omit<SkillSourceMetadata, "fingerprint"> = {
      provider: source.provider,
      repo: source.repo,
      ref: upstream.ref,
      commit: upstream.commit,
      path: relativePath,
      installedAt: new Date().toISOString(),
    };

    let prepared: StagedSkillBundle;
    try {
      prepared = await stageSkillBundle(nextSkill, realSkillDir, baseSource);
    } catch (err) {
      await cleanup();
      return fail(
        "store-error",
        `Could not prepare the updated bundle for "${skill.id}": ${(err as Error).message}`,
      );
    }
    staged = prepared;

    return {
      ok: true,
      staged: prepared,
      cleanup: async () => {
        await safeRemove(prepared.dir).catch(() => undefined);
        await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
      },
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

function syncFailureResult(
  skill: SkillDef,
  upstream: ResolvedUpstream,
  staged: StagedSkillBundle,
  check: SkillUpdateCheck,
  backup: BackupSnapshot,
  error: string,
  results?: SyncResult[],
): ApplySkillUpdateResult {
  return {
    ok: false,
    id: skill.id,
    updated: true,
    source: staged.source,
    previousFingerprint: check.currentFingerprint,
    fingerprint: staged.fingerprint,
    commit: upstream.commit,
    backup: backup.dir,
    ...(results ? { results } : {}),
    code: "sync-failed",
    error,
  };
}

/**
 * Replace the canonical bundle for an evaluated skill and fan it out through the
 * normal store -> agents sync path. Never writes anything when the upstream
 * revision cannot be downloaded, validated, or backed up.
 */
async function applyUpdateFromEvaluation(
  evaluation: SkillEvaluation,
  force: boolean,
): Promise<ApplySkillUpdateResult> {
  const { skill, check, upstream } = evaluation;
  const source = skill.source;
  if (!source) {
    return failureResult(
      skill.id,
      "no-source",
      `Skill "${skill.id}" is not from a tracked source and cannot be updated.`,
    );
  }
  if (check.localModified && !force) {
    return failureResult(skill.id, "local-modified", localModifiedMessage(skill.id), {
      previousFingerprint: check.currentFingerprint,
    });
  }
  if (check.status === "error") {
    return failureResult(
      skill.id,
      check.code ?? "upstream-error",
      check.error ?? `Could not check "${skill.id}" for updates.`,
      { previousFingerprint: check.currentFingerprint },
    );
  }
  if (!upstream) {
    return failureResult(
      skill.id,
      "upstream-error",
      `Could not resolve the upstream revision for "${skill.id}".`,
    );
  }
  if (!check.localModified && !check.updateAvailable) {
    return {
      ok: true,
      id: skill.id,
      updated: false,
      source,
      previousFingerprint: check.currentFingerprint,
      fingerprint: check.currentFingerprint,
      commit: source.commit,
    };
  }

  const pathCheck = validateRecordedSkillPath(source.path, skill.id);
  if (!pathCheck.ok) return failureResult(skill.id, "invalid-source", pathCheck.error);

  const prepared = await prepareUpstreamBundle(
    skill,
    source,
    upstream,
    pathCheck.relativePath,
    check.currentFingerprint,
  );
  if (!prepared.ok) return prepared;

  try {
    const { staged } = prepared;
    let backup: BackupSnapshot;
    try {
      backup = await snapshotSkillUpdate({
        skillId: skill.id,
        skillDir: resolveSkillSourceDir("personal", skill.id),
        reason: `update skill ${skill.id}`,
      });
    } catch (err) {
      return failureResult(
        skill.id,
        "store-error",
        `Could not back up "${skill.id}" before updating: ${(err as Error).message}`,
        { previousFingerprint: check.currentFingerprint },
      );
    }

    try {
      await commitStagedSkillBundle("personal", skill.id, staged.dir);
    } catch (err) {
      return failureResult(
        skill.id,
        "store-error",
        `Could not replace the canonical bundle for "${skill.id}": ${(err as Error).message}`,
        { backup: backup.dir, previousFingerprint: check.currentFingerprint },
      );
    }

    let syncResults: SyncResult[];
    try {
      // runSync() takes its own pre-sync snapshot of native agent configs in
      // addition to snapshotSkillUpdate() above. Both snapshots are kept
      // deliberately: `backup` is the recovery point for the previous canonical
      // bundle + native state, while runSync's snapshot belongs to the normal
      // sync path (documented in CLAUDE.md 4.9).
      syncResults = (await runSync()).results;
    } catch (err) {
      return syncFailureResult(
        skill,
        upstream,
        staged,
        check,
        backup,
        `Updated the skill in the Plexus store, but syncing agents failed: ${(err as Error).message}`,
      );
    }

    const syncErrors = syncResults.flatMap((result) =>
      result.errors.map((message) => `${result.agent}: ${message}`),
    );
    if (syncErrors.length > 0) {
      return syncFailureResult(
        skill,
        upstream,
        staged,
        check,
        backup,
        `Updated the skill in the Plexus store, but syncing some agents failed: ${syncErrors.join("; ")}`,
        syncResults,
      );
    }

    return {
      ok: true,
      id: skill.id,
      updated: true,
      source: staged.source,
      previousFingerprint: check.currentFingerprint,
      fingerprint: staged.fingerprint,
      commit: upstream.commit,
      backup: backup.dir,
      results: syncResults,
    };
  } finally {
    await prepared.cleanup();
  }
}

/**
 * Apply an upstream update to one market-backed skill.
 *
 * Refuses to touch locally modified bundles unless `force` is set. On success
 * the previous canonical bundle and native agent files are snapshotted under
 * `~/.config/plexus/backups/`, the bundle is replaced atomically (removing stale
 * files), and the store is fanned out to every installed, enabled agent via the
 * normal `runSync()` path.
 */
export async function applySkillUpdate(
  options: ApplySkillUpdateOptions,
): Promise<ApplySkillUpdateResult> {
  const { id, force = false } = options;
  const skill = (await readSkills("personal")).find((entry) => entry.id === id);
  if (!skill) {
    return failureResult(
      id,
      "not-found",
      `Skill "${id}" was not found in the Plexus personal store.`,
    );
  }
  if (!skill.source) {
    return failureResult(
      id,
      "no-source",
      `Skill "${id}" is not from a tracked source and cannot be updated.`,
    );
  }

  // Refuse local edits before doing any network work when force is not set.
  if (!force) {
    const local = await inspectLocalBundle(skill, skill.source.fingerprint);
    if (local.status === "error") {
      return failureResult(id, "store-error", local.error);
    }
    if (local.status === "modified") {
      return failureResult(id, "local-modified", localModifiedMessage(id), {
        previousFingerprint: local.fingerprint,
      });
    }
  }

  const evaluation = await evaluateSkill(skill);
  return applyUpdateFromEvaluation(evaluation, force);
}

/**
 * Update every eligible market-backed skill in the personal store.
 *
 * Untracked skills and locally modified skills (without `force`) are skipped
 * and reported separately so callers never overwrite local work silently.
 * Up-to-date skills are reported as unchanged; upstream failures are reported
 * as failed results without aborting the rest of the batch.
 */
export async function applySkillUpdates(
  options: ApplySkillUpdatesOptions = {},
): Promise<ApplySkillUpdatesResult> {
  const forceAll = options.force === true;
  const confirmedForceIds = new Set(options.forceIds ?? []);
  const skills = (await readSkills("personal")).sort((a, b) => a.id.localeCompare(b.id));
  const results: ApplySkillUpdateResult[] = [];
  const skipped: SkillUpdateSkip[] = [];

  for (const skill of skills) {
    if (!skill.source) {
      skipped.push({
        id: skill.id,
        name: skill.name,
        reason: "no-source",
        message: `Skill "${skill.id}" is not from a tracked source.`,
      });
      continue;
    }

    // Force is scoped per skill unless the CLI explicitly passed `force: true`,
    // so a stale "Update all" confirmation cannot overwrite edits to clean
    // skills that happened after the check.
    const force = forceAll || confirmedForceIds.has(skill.id);
    if (!force) {
      const local = await inspectLocalBundle(skill, skill.source.fingerprint);
      if (local.status === "error") {
        results.push(failureResult(skill.id, "store-error", local.error));
        continue;
      }
      if (local.status === "modified") {
        skipped.push({
          id: skill.id,
          name: skill.name,
          reason: "local-modified",
          message: `Skill "${skill.id}" has local modifications and was not overwritten.`,
        });
        continue;
      }
    }

    const evaluation = await evaluateSkill(skill);
    results.push(await applyUpdateFromEvaluation(evaluation, force));
  }

  const updated = results.filter((result) => result.ok && result.updated).length;
  const unchanged = results.filter((result) => result.ok && !result.updated).length;
  const failed = results.filter((result) => !result.ok).length;
  return { ok: failed === 0, updated, unchanged, failed, results, skipped };
}
