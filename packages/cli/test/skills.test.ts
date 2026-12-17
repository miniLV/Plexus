import { beforeEach, describe, expect, it, vi } from "vitest";

const { coreMock } = vi.hoisted(() => ({
  coreMock: {
    checkSkillUpdate: vi.fn(),
    checkSkillUpdates: vi.fn(),
    applySkillUpdate: vi.fn(),
    applySkillUpdates: vi.fn(),
  },
}));

vi.mock("plexus-agent-config-core", () => coreMock);

const { parseSkillsArgs, runSkillsCommand } = await import("../src/skills.js");

interface Capture {
  lines: string[];
  errors: string[];
  io: { log: (line: string) => void; error: (line: string) => void };
}

function capture(): Capture {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    io: {
      log: (line: string) => lines.push(line),
      error: (line: string) => errors.push(line),
    },
  };
}

const UP_TO_DATE = {
  id: "demo-skill",
  name: "Demo Skill",
  status: "up-to-date",
  tracked: true,
  localModified: false,
  updateAvailable: false,
  installedCommit: "1111111111111111111111111111111111111111",
  upstreamCommit: "1111111111111111111111111111111111111111",
  checkedAt: "2026-12-16T00:00:00.000Z",
};

const UPDATE_AVAILABLE = {
  ...UP_TO_DATE,
  status: "update-available",
  updateAvailable: true,
  upstreamCommit: "2222222222222222222222222222222222222222",
};

const MODIFIED = {
  ...UP_TO_DATE,
  id: "edited-skill",
  status: "modified",
  localModified: true,
  updateAvailable: true,
  upstreamCommit: "2222222222222222222222222222222222222222",
};

const NO_SOURCE = {
  id: "manual-skill",
  name: "Manual Skill",
  status: "no-source",
  tracked: false,
  localModified: false,
  updateAvailable: false,
  checkedAt: "2026-12-16T00:00:00.000Z",
};

const ERROR_CHECK = {
  ...UP_TO_DATE,
  id: "broken-skill",
  status: "error",
  tracked: false,
  code: "source-not-found",
  error: "Source repository was not found on GitHub.",
};

beforeEach(() => {
  for (const fn of Object.values(coreMock)) fn.mockReset();
});

describe("parseSkillsArgs", () => {
  it("parses check and update invocations with flags", () => {
    expect(parseSkillsArgs(["check"])).toEqual({
      ok: true,
      options: { action: "check", all: false, force: false, json: false },
    });
    expect(parseSkillsArgs(["check", "demo-skill", "--json"])).toEqual({
      ok: true,
      options: { action: "check", id: "demo-skill", all: false, force: false, json: true },
    });
    expect(parseSkillsArgs(["update", "demo-skill", "--force"])).toEqual({
      ok: true,
      options: { action: "update", id: "demo-skill", all: false, force: true, json: false },
    });
    expect(parseSkillsArgs(["update", "--all"])).toEqual({
      ok: true,
      options: { action: "update", all: true, force: false, json: false },
    });
  });

  it("rejects missing or conflicting arguments", () => {
    expect(parseSkillsArgs([])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["bogus"])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["update"])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["update", "demo-skill", "--all"])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["check", "--force"])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["check", "--all"])).toMatchObject({ ok: false });
    expect(parseSkillsArgs(["check", "--unknown"])).toMatchObject({ ok: false });
  });

  it("rejects duplicate ids and --all placed before an id", () => {
    const duplicate = parseSkillsArgs(["update", "demo-skill", "other-skill"]);
    expect(duplicate).toMatchObject({ ok: false });
    expect(!duplicate.ok && duplicate.error).toMatch(/Unexpected argument "other-skill"/);

    const duplicateCheck = parseSkillsArgs(["check", "demo-skill", "other-skill"]);
    expect(duplicateCheck).toMatchObject({ ok: false });
    expect(!duplicateCheck.ok && duplicateCheck.error).toMatch(/Unexpected argument/);

    const allThenId = parseSkillsArgs(["update", "--all", "demo-skill"]);
    expect(allThenId).toMatchObject({ ok: false });
    expect(!allThenId.ok && allThenId.error).toMatch(/either a skill id or --all/);

    // Flags may appear in any order relative to the id.
    expect(parseSkillsArgs(["update", "--force", "demo-skill"])).toEqual({
      ok: true,
      options: { action: "update", id: "demo-skill", all: false, force: true, json: false },
    });
  });
});

describe("runSkillsCommand check", () => {
  it("prints one line per skill and exits 1 when any check fails", async () => {
    coreMock.checkSkillUpdates.mockResolvedValue({
      checkedAt: "2026-12-16T00:00:00.000Z",
      skills: [UP_TO_DATE, UPDATE_AVAILABLE, MODIFIED, NO_SOURCE, ERROR_CHECK],
    });
    const out = capture();

    const code = await runSkillsCommand(["check"], out.io);

    expect(coreMock.checkSkillUpdates).toHaveBeenCalledTimes(1);
    expect(code).toBe(1); // the error row makes the check command fail
    const text = out.lines.join("\n");
    expect(text).toContain("demo-skill");
    expect(text).toContain("up to date");
    expect(text).toContain("update available");
    expect(text).toContain("locally modified");
    expect(text).toContain("untracked");
    expect(text).toContain("was not found on GitHub");
  });

  it("returns 0 when every check is healthy, even with updates available", async () => {
    coreMock.checkSkillUpdates.mockResolvedValue({
      checkedAt: "2026-12-16T00:00:00.000Z",
      skills: [UP_TO_DATE, UPDATE_AVAILABLE, MODIFIED],
    });
    const out = capture();

    expect(await runSkillsCommand(["check"], out.io)).toBe(0);
  });

  it("checks one skill and emits JSON with --json", async () => {
    coreMock.checkSkillUpdate.mockResolvedValue(UPDATE_AVAILABLE);
    const out = capture();

    const code = await runSkillsCommand(["check", "demo-skill", "--json"], out.io);

    expect(coreMock.checkSkillUpdate).toHaveBeenCalledWith("demo-skill");
    expect(code).toBe(0);
    expect(JSON.parse(out.lines.join("\n"))).toMatchObject({
      id: "demo-skill",
      status: "update-available",
    });
  });

  it("returns 1 and explains an unknown skill", async () => {
    coreMock.checkSkillUpdate.mockResolvedValue({
      ...ERROR_CHECK,
      id: "missing-skill",
      status: "error",
      code: "not-found",
      error: 'Skill "missing-skill" was not found in the Plexus personal store.',
    });
    const out = capture();

    const code = await runSkillsCommand(["check", "missing-skill"], out.io);

    expect(code).toBe(1);
    expect(out.lines.join("\n")).toContain("not found");
  });
});

describe("runSkillsCommand update", () => {
  it("updates one skill, reports per-agent results, and exits 0", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: true,
      id: "demo-skill",
      updated: true,
      commit: "2222222222222222222222222222222222222222",
      previousFingerprint: "old",
      fingerprint: "new",
      backup: "/tmp/backups/2026-12-16T00-00-00-000Z",
      results: [
        { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
        { agent: "codex", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
      ],
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "demo-skill"], out.io);

    expect(coreMock.applySkillUpdate).toHaveBeenCalledWith({ id: "demo-skill", force: false });
    expect(code).toBe(0);
    const text = out.lines.join("\n");
    expect(text).toContain("Updated demo-skill");
    expect(text).toContain("claude-code");
    expect(text).toContain("codex");
    expect(text).toContain("/tmp/backups/");
  });

  it("passes --force through and reports up-to-date skills as no-ops", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: true,
      id: "demo-skill",
      updated: false,
      commit: "1111111111111111111111111111111111111111",
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "demo-skill", "--force"], out.io);

    expect(coreMock.applySkillUpdate).toHaveBeenCalledWith({ id: "demo-skill", force: true });
    expect(code).toBe(0);
    expect(out.lines.join("\n")).toContain("already up to date");
  });

  it("exits 1 on refusal and suggests --force for local modifications", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: false,
      id: "demo-skill",
      updated: false,
      code: "local-modified",
      error: 'Skill "demo-skill" has local modifications and was not overwritten.',
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "demo-skill"], out.io);

    expect(code).toBe(1);
    const text = out.lines.join("\n");
    expect(text).toContain("local modifications");
    expect(text).toContain("--force");
  });

  it("updates all eligible skills and reports skipped entries and failures", async () => {
    coreMock.applySkillUpdates.mockResolvedValue({
      ok: false,
      updated: 1,
      unchanged: 1,
      failed: 1,
      results: [
        {
          ok: true,
          id: "demo-skill",
          updated: true,
          commit: "2222222222222222222222222222222222222222",
          results: [
            { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
          ],
        },
        {
          ok: true,
          id: "other-skill",
          updated: false,
          commit: "1111111111111111111111111111111111111111",
        },
        {
          ok: false,
          id: "broken-skill",
          updated: false,
          code: "source-not-found",
          error: "Source repository was not found on GitHub.",
        },
      ],
      skipped: [
        {
          id: "edited-skill",
          name: "Edited Skill",
          reason: "local-modified",
          message: "locally modified",
        },
        { id: "manual-skill", name: "Manual", reason: "no-source", message: "untracked" },
      ],
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "--all"], out.io);

    expect(coreMock.applySkillUpdates).toHaveBeenCalledWith({ force: false });
    expect(code).toBe(1);
    const text = out.lines.join("\n");
    expect(text).toContain("Updated demo-skill");
    expect(text).toContain("already up to date");
    expect(text).toContain("broken-skill");
    expect(text).toContain("edited-skill");
    expect(text).toContain("--force");
    expect(text).toContain("manual-skill");
    expect(text).toMatch(/1 updated.*1 unchanged.*1 failed/i);
  });

  it("exits 0 for a clean update-all run and honors --force", async () => {
    coreMock.applySkillUpdates.mockResolvedValue({
      ok: true,
      updated: 1,
      unchanged: 0,
      failed: 0,
      results: [
        {
          ok: true,
          id: "demo-skill",
          updated: true,
          commit: "2222222222222222222222222222222222222222",
        },
      ],
      skipped: [],
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "--all", "--force", "--json"], out.io);

    expect(coreMock.applySkillUpdates).toHaveBeenCalledWith({ force: true });
    expect(code).toBe(0);
    expect(JSON.parse(out.lines.join("\n"))).toMatchObject({ ok: true, updated: 1 });
  });

  it("returns 1 and prints usage for invalid invocations", async () => {
    const out = capture();

    expect(await runSkillsCommand(["update"], out.io)).toBe(1);
    expect(await runSkillsCommand(["nonsense"], out.io)).toBe(1);
    expect(await runSkillsCommand([], out.io)).toBe(1);
    expect(out.errors.join("\n")).toContain("Usage:");
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("reports backup and per-agent results when a single update sync fails", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: false,
      id: "demo-skill",
      updated: true,
      commit: "2222222222222222222222222222222222222222",
      previousFingerprint: "old",
      fingerprint: "new",
      backup: "/tmp/backups/2026-12-16T00-00-00-000Z",
      code: "sync-failed",
      error:
        "Updated the skill in the Plexus store, but syncing some agents failed: codex: disk full",
      results: [
        { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
        {
          agent: "codex",
          applied: { mcp: 0, skills: 0 },
          warnings: [],
          errors: ["disk full"],
        },
      ],
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "demo-skill"], out.io);

    expect(code).toBe(1);
    const text = out.lines.join("\n");
    expect(text).toContain("syncing some agents failed");
    expect(text).toContain("backup: /tmp/backups/2026-12-16T00-00-00-000Z");
    expect(text).toContain("claude-code");
    expect(text).toContain("codex");
    expect(text).toContain("disk full");
  });

  it("reports backup and per-agent results when a batch update entry sync fails", async () => {
    coreMock.applySkillUpdates.mockResolvedValue({
      ok: false,
      updated: 0,
      unchanged: 1,
      failed: 1,
      results: [
        {
          ok: false,
          id: "broken-skill",
          updated: true,
          commit: "2222222222222222222222222222222222222222",
          backup: "/tmp/backups/2026-12-16T00-00-00-000Z",
          code: "sync-failed",
          error:
            "Updated the skill in the Plexus store, but syncing some agents failed: codex: nope",
          results: [
            { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
            { agent: "codex", applied: { mcp: 0, skills: 0 }, warnings: [], errors: ["nope"] },
          ],
        },
        {
          ok: true,
          id: "other-skill",
          updated: false,
          commit: "1111111111111111111111111111111111111111",
        },
      ],
      skipped: [],
    });
    const out = capture();

    const code = await runSkillsCommand(["update", "--all"], out.io);

    expect(code).toBe(1);
    const text = out.lines.join("\n");
    expect(text).toContain("broken-skill");
    expect(text).toContain("backup: /tmp/backups/2026-12-16T00-00-00-000Z");
    expect(text).toContain("claude-code");
    expect(text).toContain("codex");
    expect(text).toContain("nope");
    // The sync-failed entry still counts as failed (not updated), while
    // other-skill is unchanged.
    expect(text).toContain("Summary: 0 updated, 1 unchanged, 1 failed, 0 skipped.");
  });

  it("emits the raw result as JSON for failed and sync-failed updates", async () => {
    const refused = {
      ok: false,
      id: "demo-skill",
      updated: false,
      code: "local-modified",
      error: "local modifications",
    };
    coreMock.applySkillUpdate.mockResolvedValue(refused);
    const singleOut = capture();

    expect(await runSkillsCommand(["update", "demo-skill", "--json"], singleOut.io)).toBe(1);
    expect(JSON.parse(singleOut.lines.join("\n"))).toEqual(refused);

    const syncFailed = {
      ok: false,
      id: "demo-skill",
      updated: true,
      commit: "2222222222222222222222222222222222222222",
      backup: "/tmp/backups/2026-12-16T00-00-00-000Z",
      code: "sync-failed",
      error: "sync failed",
      results: [{ agent: "codex", applied: { mcp: 0, skills: 0 }, warnings: [], errors: ["nope"] }],
    };
    coreMock.applySkillUpdate.mockResolvedValue(syncFailed);
    const syncOut = capture();

    expect(await runSkillsCommand(["update", "demo-skill", "--json"], syncOut.io)).toBe(1);
    expect(JSON.parse(syncOut.lines.join("\n"))).toEqual(syncFailed);

    const batchFailed = {
      ok: false,
      updated: 0,
      unchanged: 0,
      failed: 1,
      results: [{ ok: false, id: "demo-skill", updated: false, code: "upstream-error" }],
      skipped: [],
    };
    coreMock.applySkillUpdates.mockResolvedValue(batchFailed);
    const batchOut = capture();

    expect(await runSkillsCommand(["update", "--all", "--json"], batchOut.io)).toBe(1);
    expect(JSON.parse(batchOut.lines.join("\n"))).toEqual(batchFailed);
  });

  it("exits 1 with a clear message when the core call throws", async () => {
    coreMock.applySkillUpdate.mockRejectedValue(new Error("network down"));
    const updateOut = capture();

    expect(await runSkillsCommand(["update", "demo-skill"], updateOut.io)).toBe(1);
    expect(updateOut.errors.join("\n")).toContain("Skill update failed: network down");
    expect(updateOut.lines).toEqual([]);

    coreMock.checkSkillUpdates.mockRejectedValue(new Error("github timeout"));
    const checkOut = capture();

    expect(await runSkillsCommand(["check"], checkOut.io)).toBe(1);
    expect(checkOut.errors.join("\n")).toContain("Skill update failed: github timeout");
  });
});
