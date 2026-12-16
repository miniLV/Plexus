import type { SkillUpdateCheck } from "plexus-agent-config-core";

/**
 * Pure view-model helpers for the Skills page update panel.
 *
 * The UI merges two independent API results:
 * - `GET /api/skills/effective` — every effective skill row, including team and
 *   native-only rows that are not in the personal store;
 * - `GET /api/skills/updates` — one check per personal-store skill.
 *
 * Team/native rows have no update check and must stay untracked (no update
 * action). Everything here is deterministic and network-free so it can be
 * unit tested without a browser.
 */

export type SkillUpdateAuthority = "personal" | "team" | "native";

/** Minimal shape the update view needs from an effective skill row. */
export interface SkillUpdateRowInput {
  id: string;
  authority: SkillUpdateAuthority;
}

export type SkillUpdateLookup =
  | { state: "loading" }
  | { state: "error"; message?: string }
  | { state: "ready"; checks: readonly SkillUpdateCheck[]; checkedAt?: string };

export type SkillUpdateViewStatus =
  | "loading"
  | "update-available"
  | "modified"
  | "up-to-date"
  | "untracked"
  | "check-failed";

export type UntrackedReason = "team" | "native" | "no-source";

export interface SkillUpdateRowView {
  id: string;
  status: SkillUpdateViewStatus;
  tracked: boolean;
  localModified: boolean;
  updateAvailable: boolean;
  /** One-click update is offered for this row. */
  canUpdate: boolean;
  /** Updating replaces local edits, so the caller must ask for confirmation. */
  requiresConfirmation: boolean;
  untrackedReason?: UntrackedReason;
  /** Upstream/check failure message, when the row could not be checked. */
  error?: string;
  installedCommit?: string;
  upstreamCommit?: string;
  upstreamRef?: string;
  sourceRepo?: string;
}

export interface SkillUpdateSummary {
  total: number;
  tracked: number;
  updateAvailable: number;
  modified: number;
  upToDate: number;
  untracked: number;
  untrackedTeam: number;
  untrackedNative: number;
  untrackedNoSource: number;
  checkFailed: number;
  loading: number;
  checkedAt?: string;
  /**
   * Skills eligible for "Update all": rows with an upstream update or local
   * modifications. Locally modified rows are overwritten only after the caller
   * confirms, which is why `confirmationIds` is reported separately.
   */
  updateAllIds: string[];
  /**
   * Rows whose local edits a forced "Update all" could overwrite: modified
   * rows plus locally modified rows whose check failed (their upstream check is
   * retried during apply, so force must not touch them unconfirmed either).
   */
  confirmationIds: string[];
  updateAllRequiresConfirmation: boolean;
}

export interface SkillUpdateView {
  rows: SkillUpdateRowView[];
  byId: Record<string, SkillUpdateRowView>;
  summary: SkillUpdateSummary;
  checkedAt?: string;
}

function baseRow(id: string): SkillUpdateRowView {
  return {
    id,
    status: "untracked",
    tracked: false,
    localModified: false,
    updateAvailable: false,
    canUpdate: false,
    requiresConfirmation: false,
  };
}

function untrackedRow(id: string, untrackedReason: UntrackedReason): SkillUpdateRowView {
  return { ...baseRow(id), status: "untracked", untrackedReason };
}

function loadingRow(id: string): SkillUpdateRowView {
  return { ...baseRow(id), status: "loading" };
}

function checkFailedRow(
  id: string,
  error: string | undefined,
  extra?: Partial<SkillUpdateRowView>,
): SkillUpdateRowView {
  return { ...baseRow(id), ...extra, status: "check-failed", error };
}

function rowFromCheck(row: SkillUpdateRowInput, check: SkillUpdateCheck): SkillUpdateRowView {
  const shared = {
    installedCommit: check.installedCommit,
    upstreamCommit: check.upstreamCommit,
    upstreamRef: check.upstreamRef,
    sourceRepo: check.source?.repo,
  };

  if (!check.tracked || check.status === "no-source") {
    return { ...untrackedRow(row.id, "no-source"), ...shared };
  }

  if (check.status === "error") {
    return checkFailedRow(row.id, check.error, {
      ...shared,
      tracked: true,
      localModified: check.localModified,
      updateAvailable: check.updateAvailable,
    });
  }

  if (check.status === "modified" || check.localModified) {
    return {
      ...baseRow(row.id),
      ...shared,
      status: "modified",
      tracked: true,
      localModified: true,
      updateAvailable: check.updateAvailable,
      canUpdate: true,
      requiresConfirmation: true,
    };
  }

  if (check.status === "update-available" || check.updateAvailable) {
    return {
      ...baseRow(row.id),
      ...shared,
      status: "update-available",
      tracked: true,
      updateAvailable: true,
      canUpdate: true,
    };
  }

  if (check.status === "up-to-date") {
    return {
      ...baseRow(row.id),
      ...shared,
      status: "up-to-date",
      tracked: true,
    };
  }

  return checkFailedRow(row.id, check.error, { ...shared, tracked: check.tracked });
}

function buildSummary(rows: SkillUpdateRowView[], checkedAt?: string): SkillUpdateSummary {
  const summary: SkillUpdateSummary = {
    total: rows.length,
    tracked: 0,
    updateAvailable: 0,
    modified: 0,
    upToDate: 0,
    untracked: 0,
    untrackedTeam: 0,
    untrackedNative: 0,
    untrackedNoSource: 0,
    checkFailed: 0,
    loading: 0,
    checkedAt,
    updateAllIds: [],
    confirmationIds: [],
    updateAllRequiresConfirmation: false,
  };

  for (const row of rows) {
    if (row.tracked) summary.tracked += 1;
    switch (row.status) {
      case "update-available":
        summary.updateAvailable += 1;
        break;
      case "modified":
        summary.modified += 1;
        break;
      case "up-to-date":
        summary.upToDate += 1;
        break;
      case "untracked":
        summary.untracked += 1;
        if (row.untrackedReason === "team") summary.untrackedTeam += 1;
        else if (row.untrackedReason === "native") summary.untrackedNative += 1;
        else summary.untrackedNoSource += 1;
        break;
      case "check-failed":
        summary.checkFailed += 1;
        break;
      case "loading":
        summary.loading += 1;
        break;
    }
    if (row.canUpdate) summary.updateAllIds.push(row.id);
    if (
      row.requiresConfirmation ||
      (row.status === "check-failed" && row.tracked && row.localModified)
    ) {
      summary.confirmationIds.push(row.id);
    }
  }

  summary.updateAllRequiresConfirmation =
    summary.updateAllIds.length > 0 && summary.confirmationIds.length > 0;
  return summary;
}

/**
 * Merge effective skill rows with update checks.
 *
 * Team and native rows never have a personal-store check, so they are treated
 * as untracked regardless of the lookup state. A personal row without a check
 * after the report loaded is reported as a check failure instead of offering an
 * unsafe update.
 */
export function buildSkillUpdateView(
  rows: readonly SkillUpdateRowInput[],
  lookup: SkillUpdateLookup,
): SkillUpdateView {
  const checkById = new Map<string, SkillUpdateCheck>();
  if (lookup.state === "ready") {
    for (const check of lookup.checks) checkById.set(check.id, check);
  }

  const viewRows = rows.map((row) => {
    if (row.authority === "team") return untrackedRow(row.id, "team");
    if (row.authority === "native") return untrackedRow(row.id, "native");

    if (lookup.state === "loading") return loadingRow(row.id);
    // The panel shows the request-level error once; rows stay generic.
    if (lookup.state === "error") return checkFailedRow(row.id, undefined);

    const check = checkById.get(row.id);
    if (!check) return checkFailedRow(row.id, undefined);
    return rowFromCheck(row, check);
  });

  const checkedAt = lookup.state === "ready" ? lookup.checkedAt : undefined;
  const byId: Record<string, SkillUpdateRowView> = {};
  for (const row of viewRows) byId[row.id] = row;

  return {
    rows: viewRows,
    byId,
    summary: buildSummary(viewRows, checkedAt),
    checkedAt,
  };
}

export type SkillUpdatePlan =
  | { kind: "update"; id: string; force: boolean }
  | {
      kind: "none";
      reason: "not-found" | "loading" | "untracked" | "up-to-date" | "check-failed";
    };

/**
 * Decide what a per-row Update click should send. Locally modified skills
 * always carry `force: true`; the caller must confirm before using that plan.
 */
export function planSkillUpdate(row: SkillUpdateRowView | undefined): SkillUpdatePlan {
  if (!row) return { kind: "none", reason: "not-found" };
  if (row.canUpdate) {
    return { kind: "update", id: row.id, force: row.requiresConfirmation };
  }
  switch (row.status) {
    case "loading":
      return { kind: "none", reason: "loading" };
    case "untracked":
      return { kind: "none", reason: "untracked" };
    case "up-to-date":
      return { kind: "none", reason: "up-to-date" };
    default:
      return { kind: "none", reason: "check-failed" };
  }
}

export type UpdateAllPlan =
  | { kind: "update-all"; ids: string[]; force: boolean; confirmationIds: string[] }
  | { kind: "none"; reason: "loading" | "no-eligible" };

/**
 * Decide what the "Update all" click should send.
 *
 * Update all covers every row that has an upstream update or local edits. If
 * any eligible row is locally modified, `force` is required and
 * `confirmationIds` lists exactly the skills whose local changes will be
 * replaced, so the caller can ask for an explicit confirmation first.
 */
export function planUpdateAll(summary: SkillUpdateSummary): UpdateAllPlan {
  if (summary.updateAllIds.length === 0) {
    return { kind: "none", reason: summary.loading > 0 ? "loading" : "no-eligible" };
  }
  const force = summary.updateAllRequiresConfirmation;
  return {
    kind: "update-all",
    ids: [...summary.updateAllIds],
    force,
    confirmationIds: force ? [...summary.confirmationIds] : [],
  };
}

export interface SingleUpdateOutcome {
  id: string;
  status: "updated" | "unchanged" | "sync-failed" | "failed";
  ok: boolean;
  updated: boolean;
  error?: string;
  code?: string;
  backup?: string;
  commit?: string;
  /** Agents whose native sync completed without errors. */
  syncedAgents: string[];
  /** Flattened `agent: error` messages from the sync fan-out. */
  syncErrors: string[];
}

export interface SkillUpdateFailure {
  id: string;
  name?: string;
  error?: string;
  code?: string;
}

export interface BatchUpdateOutcome {
  ok: boolean;
  updated: string[];
  unchanged: string[];
  failed: SkillUpdateFailure[];
  syncFailed: SkillUpdateFailure[];
  skippedModified: SkillUpdateFailure[];
  skippedNoSource: SkillUpdateFailure[];
  /** Whole-request error when the batch never ran (for example HTTP 400/500). */
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function syncDetails(value: unknown): { syncedAgents: string[]; syncErrors: string[] } {
  const syncedAgents: string[] = [];
  const syncErrors: string[] = [];
  if (!Array.isArray(value)) return { syncedAgents, syncErrors };
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const agent = stringValue(entry.agent) ?? "unknown";
    const errors = Array.isArray(entry.errors)
      ? entry.errors.filter((message): message is string => typeof message === "string")
      : [];
    if (errors.length === 0) syncedAgents.push(agent);
    for (const message of errors) syncErrors.push(`${agent}: ${message}`);
  }
  return { syncedAgents, syncErrors };
}

/**
 * Normalize the `POST /api/skills/updates` single-skill response into the
 * states the Skills page renders: updated, unchanged, store updated but agent
 * sync failed, or failed without writing.
 */
export function parseSingleUpdateOutcome(
  payload: unknown,
  fallbackId: string,
): SingleUpdateOutcome {
  const record = isRecord(payload) ? payload : undefined;
  const id = stringValue(record?.id) ?? fallbackId;
  const ok = booleanValue(record?.ok);
  const updated = booleanValue(record?.updated);

  // Route-level errors (400/404/500) return `{ error }` without a result body.
  if (!record || ok === undefined || updated === undefined) {
    return {
      id,
      status: "failed",
      ok: false,
      updated: false,
      error: stringValue(record?.error),
      syncedAgents: [],
      syncErrors: [],
    };
  }

  const { syncedAgents, syncErrors } = syncDetails(record.results);
  const base = {
    id,
    ok,
    updated,
    error: stringValue(record.error),
    code: stringValue(record.code),
    backup: stringValue(record.backup),
    commit: stringValue(record.commit),
    syncedAgents,
    syncErrors,
  };

  if (ok && updated) return { ...base, status: "updated" };
  if (ok) return { ...base, status: "unchanged" };
  if (updated) return { ...base, status: "sync-failed" };
  return { ...base, status: "failed" };
}

/**
 * Normalize the `POST /api/skills/updates` `{ all: true }` response. Per-skill
 * failures, post-write sync failures, and protected/skipped skills are kept
 * apart so the UI can report each category honestly.
 */
export function parseBatchUpdateOutcome(payload: unknown): BatchUpdateOutcome {
  const record = isRecord(payload) ? payload : undefined;
  const results = Array.isArray(record?.results) ? record.results : undefined;

  if (!record || !results) {
    return {
      ok: false,
      updated: [],
      unchanged: [],
      failed: [],
      syncFailed: [],
      skippedModified: [],
      skippedNoSource: [],
      error: stringValue(record?.error),
    };
  }

  const updated: string[] = [];
  const unchanged: string[] = [];
  const failed: SkillUpdateFailure[] = [];
  const syncFailed: SkillUpdateFailure[] = [];

  for (const raw of results) {
    if (!isRecord(raw)) continue;
    const id = stringValue(raw.id) ?? "unknown";
    const resultOk = raw.ok === true;
    const wasUpdated = raw.updated === true;
    if (resultOk && wasUpdated) {
      updated.push(id);
    } else if (resultOk) {
      unchanged.push(id);
    } else {
      const failure: SkillUpdateFailure = {
        id,
        error: stringValue(raw.error),
        code: stringValue(raw.code),
      };
      if (wasUpdated) syncFailed.push(failure);
      else failed.push(failure);
    }
  }

  const skippedModified: SkillUpdateFailure[] = [];
  const skippedNoSource: SkillUpdateFailure[] = [];
  const skipped = Array.isArray(record.skipped) ? record.skipped : [];
  for (const raw of skipped) {
    if (!isRecord(raw)) continue;
    const entry: SkillUpdateFailure = {
      id: stringValue(raw.id) ?? "unknown",
      name: stringValue(raw.name),
      error: stringValue(raw.message),
    };
    if (raw.reason === "local-modified") skippedModified.push(entry);
    else if (raw.reason === "no-source") skippedNoSource.push(entry);
  }

  const ok = failed.length + syncFailed.length === 0 && record.ok !== false;
  return {
    ok,
    updated,
    unchanged,
    failed,
    syncFailed,
    skippedModified,
    skippedNoSource,
    error: stringValue(record.error),
  };
}

/** First 7 characters of a commit SHA for compact UI labels. */
export function shortCommit(commit: string | undefined): string {
  return commit?.trim().slice(0, 7) ?? "";
}
