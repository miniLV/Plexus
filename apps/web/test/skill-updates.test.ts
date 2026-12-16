import type { SkillUpdateCheck } from "plexus-agent-config-core";
import { describe, expect, it } from "vitest";
import {
  type SkillUpdateRowInput,
  buildSkillUpdateView,
  parseBatchUpdateOutcome,
  parseSingleUpdateOutcome,
  planSkillUpdate,
  planUpdateAll,
  shortCommit,
} from "../lib/skill-updates";

function makeCheck(
  overrides: Partial<SkillUpdateCheck> & Pick<SkillUpdateCheck, "id" | "status">,
): SkillUpdateCheck {
  return {
    name: overrides.id,
    tracked: overrides.status !== "no-source",
    localModified: false,
    updateAvailable: false,
    checkedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

const rows: SkillUpdateRowInput[] = [
  { id: "fresh", authority: "personal" },
  { id: "outdated", authority: "personal" },
  { id: "edited", authority: "personal" },
  { id: "clean", authority: "personal" },
  { id: "manual", authority: "personal" },
];

const readyChecks: SkillUpdateCheck[] = [
  makeCheck({
    id: "fresh",
    status: "update-available",
    tracked: true,
    updateAvailable: true,
    installedCommit: "1111111111111111111111111111111111111111",
    upstreamCommit: "2222222222222222222222222222222222222222",
    upstreamRef: "main",
    source: {
      provider: "github",
      repo: "acme/demo",
      ref: "main",
      commit: "1111111111111111111111111111111111111111",
      path: "skills/demo/SKILL.md",
      fingerprint: "fp-1",
    },
  }),
  makeCheck({
    id: "outdated",
    status: "update-available",
    tracked: true,
    updateAvailable: true,
    installedCommit: "1111111111111111111111111111111111111111",
    upstreamCommit: "2222222222222222222222222222222222222222",
  }),
  makeCheck({
    id: "edited",
    status: "modified",
    tracked: true,
    localModified: true,
    updateAvailable: true,
    installedCommit: "1111111111111111111111111111111111111111",
    upstreamCommit: "2222222222222222222222222222222222222222",
  }),
  makeCheck({
    id: "clean",
    status: "up-to-date",
    tracked: true,
    installedCommit: "1111111111111111111111111111111111111111",
    upstreamCommit: "1111111111111111111111111111111111111111",
  }),
  makeCheck({ id: "manual", status: "no-source", tracked: false }),
];

describe("buildSkillUpdateView", () => {
  it("classifies personal rows by their check result", () => {
    const view = buildSkillUpdateView(rows, {
      state: "ready",
      checks: readyChecks,
      checkedAt: "2026-12-16T01:02:03.000Z",
    });

    expect(view.byId.fresh).toMatchObject({
      status: "update-available",
      tracked: true,
      localModified: false,
      updateAvailable: true,
      canUpdate: true,
      requiresConfirmation: false,
      installedCommit: "1111111111111111111111111111111111111111",
      upstreamCommit: "2222222222222222222222222222222222222222",
      upstreamRef: "main",
      sourceRepo: "acme/demo",
    });
    expect(view.byId.edited).toMatchObject({
      status: "modified",
      tracked: true,
      localModified: true,
      updateAvailable: true,
      canUpdate: true,
      requiresConfirmation: true,
    });
    expect(view.byId.clean).toMatchObject({
      status: "up-to-date",
      tracked: true,
      canUpdate: false,
      requiresConfirmation: false,
    });
    expect(view.byId.manual).toMatchObject({
      status: "untracked",
      tracked: false,
      canUpdate: false,
      untrackedReason: "no-source",
    });
    expect(view.byId.outdated).toMatchObject({
      status: "update-available",
      canUpdate: true,
      requiresConfirmation: false,
    });
  });

  it("treats team and native rows as untracked even if a check with the same id exists", () => {
    const mixedRows: SkillUpdateRowInput[] = [
      { id: "team-skill", authority: "team" },
      { id: "native-skill", authority: "native" },
      { id: "personal-skill", authority: "personal" },
    ];
    const checks: SkillUpdateCheck[] = [
      makeCheck({
        id: "team-skill",
        status: "update-available",
        tracked: true,
        updateAvailable: true,
        upstreamCommit: "2222222222222222222222222222222222222222",
      }),
      makeCheck({
        id: "personal-skill",
        status: "up-to-date",
        tracked: true,
      }),
    ];

    const view = buildSkillUpdateView(mixedRows, { state: "ready", checks });

    expect(view.byId["team-skill"]).toMatchObject({
      status: "untracked",
      untrackedReason: "team",
      canUpdate: false,
      updateAvailable: false,
    });
    expect(view.byId["native-skill"]).toMatchObject({
      status: "untracked",
      untrackedReason: "native",
      canUpdate: false,
    });
    expect(view.byId["personal-skill"].status).toBe("up-to-date");
  });

  it("marks personal rows as loading until checks arrive and preserves untracked team/native rows", () => {
    const mixedRows: SkillUpdateRowInput[] = [
      { id: "team-skill", authority: "team" },
      { id: "native-skill", authority: "native" },
      { id: "personal-skill", authority: "personal" },
    ];

    const view = buildSkillUpdateView(mixedRows, { state: "loading" });

    expect(view.byId["team-skill"]).toMatchObject({
      status: "untracked",
      untrackedReason: "team",
      canUpdate: false,
    });
    expect(view.byId["native-skill"]).toMatchObject({
      status: "untracked",
      untrackedReason: "native",
      canUpdate: false,
    });
    expect(view.byId["personal-skill"]).toMatchObject({
      status: "loading",
      canUpdate: false,
    });
    expect(view.summary).toMatchObject({ loading: 1, untracked: 2 });
  });

  it("surfaces check failures and failed check requests without offering an update", () => {
    const editedAndBroken = buildSkillUpdateView(rows, {
      state: "ready",
      checks: [
        ...readyChecks.filter((check) => check.id !== "fresh"),
        makeCheck({
          id: "fresh",
          status: "error",
          tracked: true,
          localModified: true,
          code: "source-not-found",
          error: "Source repository was not found on GitHub.",
        }),
      ],
    });

    expect(editedAndBroken.byId.fresh).toMatchObject({
      status: "check-failed",
      tracked: true,
      localModified: true,
      canUpdate: false,
      requiresConfirmation: false,
      error: "Source repository was not found on GitHub.",
    });

    const requestFailed = buildSkillUpdateView([{ id: "fresh", authority: "personal" }], {
      state: "error",
      message: "GitHub rate limit exceeded",
    });
    expect(requestFailed.byId.fresh).toMatchObject({
      status: "check-failed",
      canUpdate: false,
    });
    expect(requestFailed.byId.fresh.error).toBeUndefined();
    expect(requestFailed.summary.checkFailed).toBe(1);
  });

  it("does not offer an update when a personal row has no matching check result", () => {
    const view = buildSkillUpdateView([{ id: "just-added", authority: "personal" }], {
      state: "ready",
      checks: [],
    });

    expect(view.byId["just-added"]).toMatchObject({
      status: "check-failed",
      canUpdate: false,
    });
    expect(view.byId["just-added"].error).toBeUndefined();
  });

  it("keeps a modified skill updatable only with confirmation, even when upstream did not move", () => {
    const view = buildSkillUpdateView([{ id: "edited", authority: "personal" }], {
      state: "ready",
      checks: [
        makeCheck({
          id: "edited",
          status: "modified",
          tracked: true,
          localModified: true,
          updateAvailable: false,
          installedCommit: "1111111111111111111111111111111111111111",
        }),
      ],
    });

    expect(view.byId.edited).toMatchObject({
      status: "modified",
      localModified: true,
      updateAvailable: false,
      canUpdate: true,
      requiresConfirmation: true,
    });
    expect(view.summary).toMatchObject({
      modified: 1,
      updateAvailable: 0,
      updateAllIds: ["edited"],
      confirmationIds: ["edited"],
      updateAllRequiresConfirmation: true,
    });
  });

  it("summarizes counts and update-all eligibility in row order", () => {
    const mixedRows: SkillUpdateRowInput[] = [
      { id: "team-skill", authority: "team" },
      { id: "native-skill", authority: "native" },
      ...rows,
    ];
    const view = buildSkillUpdateView(mixedRows, {
      state: "ready",
      checks: readyChecks,
      checkedAt: "2026-12-16T01:02:03.000Z",
    });

    expect(view.checkedAt).toBe("2026-12-16T01:02:03.000Z");
    expect(view.rows.map((row) => row.id)).toEqual([
      "team-skill",
      "native-skill",
      "fresh",
      "outdated",
      "edited",
      "clean",
      "manual",
    ]);
    expect(view.summary).toMatchObject({
      total: 7,
      tracked: 4,
      updateAvailable: 2,
      modified: 1,
      upToDate: 1,
      untracked: 3,
      untrackedTeam: 1,
      untrackedNative: 1,
      untrackedNoSource: 1,
      checkFailed: 0,
      loading: 0,
      checkedAt: "2026-12-16T01:02:03.000Z",
      updateAllIds: ["fresh", "outdated", "edited"],
      confirmationIds: ["edited"],
      updateAllRequiresConfirmation: true,
    });
  });

  it("lists locally modified check-failed rows in the update-all confirmation", () => {
    const view = buildSkillUpdateView(
      [
        { id: "fresh", authority: "personal" },
        { id: "broken", authority: "personal" },
      ],
      {
        state: "ready",
        checks: [
          readyChecks[0],
          makeCheck({
            id: "broken",
            status: "error",
            tracked: true,
            localModified: true,
            code: "upstream-error",
            error: "GitHub rate limit exceeded",
          }),
        ],
      },
    );

    expect(view.byId.broken).toMatchObject({
      status: "check-failed",
      tracked: true,
      localModified: true,
      canUpdate: false,
    });
    expect(view.summary).toMatchObject({
      updateAllIds: ["fresh"],
      confirmationIds: ["broken"],
      updateAllRequiresConfirmation: true,
    });
    expect(planUpdateAll(view.summary)).toEqual({
      kind: "update-all",
      ids: ["fresh"],
      force: true,
      confirmationIds: ["broken"],
    });
  });

  it("never offers update-all when the only locally modified skills failed their checks", () => {
    const view = buildSkillUpdateView([{ id: "broken", authority: "personal" }], {
      state: "ready",
      checks: [
        makeCheck({
          id: "broken",
          status: "error",
          tracked: true,
          localModified: true,
          code: "upstream-error",
          error: "GitHub rate limit exceeded",
        }),
      ],
    });

    expect(view.summary.updateAllIds).toEqual([]);
    expect(view.summary.confirmationIds).toEqual(["broken"]);
    expect(view.summary.updateAllRequiresConfirmation).toBe(false);
    expect(planUpdateAll(view.summary)).toEqual({ kind: "none", reason: "no-eligible" });
  });

  it("ignores checks for skills that are not effective rows", () => {
    const view = buildSkillUpdateView([{ id: "fresh", authority: "personal" }], {
      state: "ready",
      checks: [readyChecks[0], ...readyChecks.slice(1)],
    });

    expect(view.rows).toHaveLength(1);
    expect(view.summary).toMatchObject({
      total: 1,
      tracked: 1,
      updateAvailable: 1,
      updateAllIds: ["fresh"],
      confirmationIds: [],
      updateAllRequiresConfirmation: false,
    });
  });
});

describe("planSkillUpdate", () => {
  const view = buildSkillUpdateView(rows, { state: "ready", checks: readyChecks });

  it("plans a plain update for update-available rows", () => {
    expect(planSkillUpdate(view.byId.fresh)).toEqual({
      kind: "update",
      id: "fresh",
      force: false,
    });
  });

  it("forces updates for locally modified rows so the caller knows to confirm", () => {
    expect(planSkillUpdate(view.byId.edited)).toEqual({
      kind: "update",
      id: "edited",
      force: true,
    });
  });

  it("refuses to plan an update for untracked and up-to-date rows", () => {
    expect(planSkillUpdate(view.byId.clean)).toEqual({ kind: "none", reason: "up-to-date" });
    expect(planSkillUpdate(view.byId.manual)).toEqual({ kind: "none", reason: "untracked" });
  });

  it("refuses to plan updates while loading or after a failed check", () => {
    const loading = buildSkillUpdateView([{ id: "fresh", authority: "personal" }], {
      state: "loading",
    });
    expect(planSkillUpdate(loading.byId.fresh)).toEqual({ kind: "none", reason: "loading" });

    const failed = buildSkillUpdateView([{ id: "fresh", authority: "personal" }], {
      state: "error",
      message: "network down",
    });
    expect(planSkillUpdate(failed.byId.fresh)).toEqual({ kind: "none", reason: "check-failed" });
    expect(planSkillUpdate(undefined)).toEqual({ kind: "none", reason: "not-found" });
  });
});

describe("planUpdateAll", () => {
  it("requires force and lists modified ids when locally modified skills are eligible", () => {
    const view = buildSkillUpdateView(rows, { state: "ready", checks: readyChecks });

    expect(planUpdateAll(view.summary)).toEqual({
      kind: "update-all",
      ids: ["fresh", "outdated", "edited"],
      force: true,
      confirmationIds: ["edited"],
    });
  });

  it("runs without force and without confirmation when every eligible skill is clean", () => {
    const view = buildSkillUpdateView(
      [
        { id: "outdated", authority: "personal" },
        { id: "clean", authority: "personal" },
        { id: "manual", authority: "personal" },
      ],
      { state: "ready", checks: readyChecks },
    );

    expect(planUpdateAll(view.summary)).toEqual({
      kind: "update-all",
      ids: ["outdated"],
      force: false,
      confirmationIds: [],
    });
  });

  it("reports why update-all is unavailable", () => {
    const noUpdates = buildSkillUpdateView(
      [
        { id: "clean", authority: "personal" },
        { id: "manual", authority: "personal" },
      ],
      { state: "ready", checks: readyChecks },
    );
    expect(planUpdateAll(noUpdates.summary)).toEqual({ kind: "none", reason: "no-eligible" });

    const loading = buildSkillUpdateView([{ id: "fresh", authority: "personal" }], {
      state: "loading",
    });
    expect(planUpdateAll(loading.summary)).toEqual({ kind: "none", reason: "loading" });
  });
});

describe("parseSingleUpdateOutcome", () => {
  it("reports a successful update with the synced agents and backup", () => {
    const outcome = parseSingleUpdateOutcome(
      {
        ok: true,
        id: "demo-skill",
        updated: true,
        backup: "/tmp/plexus-backups/snapshot",
        commit: "2222222222222222222222222222222222222222",
        results: [
          { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
          { agent: "cursor", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
        ],
      },
      "fallback-id",
    );

    expect(outcome).toMatchObject({
      id: "demo-skill",
      status: "updated",
      ok: true,
      updated: true,
      backup: "/tmp/plexus-backups/snapshot",
      commit: "2222222222222222222222222222222222222222",
      syncedAgents: ["claude-code", "cursor"],
      syncErrors: [],
    });
  });

  it("reports an up-to-date skill as unchanged", () => {
    const outcome = parseSingleUpdateOutcome(
      { ok: true, id: "demo-skill", updated: false },
      "fallback-id",
    );

    expect(outcome).toMatchObject({
      id: "demo-skill",
      status: "unchanged",
      ok: true,
      updated: false,
    });
    expect(outcome.syncedAgents).toEqual([]);
  });

  it("distinguishes a store update whose agent sync failed", () => {
    const outcome = parseSingleUpdateOutcome(
      {
        ok: false,
        id: "demo-skill",
        updated: true,
        commit: "2222222222222222222222222222222222222222",
        code: "sync-failed",
        error:
          "Updated the skill in the Plexus store, but syncing some agents failed: cursor: EACCES",
        results: [
          { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
          { agent: "cursor", applied: { mcp: 0, skills: 0 }, warnings: [], errors: ["EACCES"] },
        ],
      },
      "fallback-id",
    );

    expect(outcome).toMatchObject({
      status: "sync-failed",
      ok: false,
      updated: true,
      code: "sync-failed",
      syncedAgents: ["claude-code"],
      syncErrors: ["cursor: EACCES"],
    });
    expect(outcome.error).toContain("syncing some agents failed");
  });

  it("reports a refused or failed update with the error message", () => {
    const outcome = parseSingleUpdateOutcome(
      {
        ok: false,
        id: "demo-skill",
        updated: false,
        code: "local-modified",
        error: "Skill has local modifications",
      },
      "fallback-id",
    );

    expect(outcome).toMatchObject({
      id: "demo-skill",
      status: "failed",
      ok: false,
      updated: false,
      code: "local-modified",
      error: "Skill has local modifications",
    });
  });

  it("normalizes route-level and malformed responses into failures", () => {
    expect(parseSingleUpdateOutcome({ error: "Provide a skill id or all: true" }, "demo")).toEqual({
      id: "demo",
      status: "failed",
      ok: false,
      updated: false,
      error: "Provide a skill id or all: true",
      syncedAgents: [],
      syncErrors: [],
    });

    expect(parseSingleUpdateOutcome(null, "demo")).toMatchObject({
      id: "demo",
      status: "failed",
      ok: false,
      updated: false,
      syncedAgents: [],
      syncErrors: [],
    });
  });
});

describe("parseBatchUpdateOutcome", () => {
  it("reports updated, unchanged, and skipped skills from an update-all response", () => {
    const outcome = parseBatchUpdateOutcome({
      ok: true,
      updated: 1,
      unchanged: 1,
      failed: 0,
      results: [
        {
          ok: true,
          id: "demo-skill",
          updated: true,
          commit: "2222222222222222222222222222222222222222",
        },
        { ok: true, id: "other-skill", updated: false },
      ],
      skipped: [
        {
          id: "edited-skill",
          name: "Edited Skill",
          reason: "local-modified",
          message: "Skill has local modifications",
        },
        {
          id: "manual-skill",
          name: "Manual Skill",
          reason: "no-source",
          message: "Skill is not from a tracked source",
        },
      ],
    });

    expect(outcome).toMatchObject({
      ok: true,
      updated: ["demo-skill"],
      unchanged: ["other-skill"],
      failed: [],
      syncFailed: [],
      skippedModified: [
        { id: "edited-skill", name: "Edited Skill", error: "Skill has local modifications" },
      ],
      skippedNoSource: [
        { id: "manual-skill", name: "Manual Skill", error: "Skill is not from a tracked source" },
      ],
    });
    expect(outcome.error).toBeUndefined();
  });

  it("separates per-skill failures and post-update sync failures", () => {
    const outcome = parseBatchUpdateOutcome({
      ok: false,
      updated: 1,
      unchanged: 0,
      failed: 1,
      results: [
        {
          ok: false,
          id: "broken-skill",
          updated: false,
          code: "source-not-found",
          error: "Source repository was not found",
        },
        {
          ok: false,
          id: "sync-skill",
          updated: true,
          code: "sync-failed",
          error: "Syncing some agents failed",
        },
      ],
      skipped: [],
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.failed).toEqual([
      { id: "broken-skill", error: "Source repository was not found", code: "source-not-found" },
    ]);
    expect(outcome.syncFailed).toEqual([
      { id: "sync-skill", error: "Syncing some agents failed", code: "sync-failed" },
    ]);
    expect(outcome.updated).toEqual([]);
    expect(outcome.unchanged).toEqual([]);
  });

  it("normalizes route-level and malformed responses into a whole-request error", () => {
    expect(parseBatchUpdateOutcome({ error: "id must be a non-empty string" })).toMatchObject({
      ok: false,
      updated: [],
      unchanged: [],
      failed: [],
      syncFailed: [],
      skippedModified: [],
      skippedNoSource: [],
      error: "id must be a non-empty string",
    });

    expect(parseBatchUpdateOutcome("nope")).toMatchObject({
      ok: false,
      updated: [],
      unchanged: [],
      failed: [],
      error: undefined,
    });
  });
});

describe("shortCommit", () => {
  it("shortens full commit SHAs and tolerates missing values", () => {
    expect(shortCommit("2222222222222222222222222222222222222222")).toBe("2222222");
    expect(shortCommit("abc123")).toBe("abc123");
    expect(shortCommit("")).toBe("");
    expect(shortCommit(undefined)).toBe("");
  });
});
