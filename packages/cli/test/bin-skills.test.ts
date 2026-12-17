/**
 * Wiring test: `plexus skills ...` must dispatch through bin.ts into the
 * skills command module, including exit codes for failed commands. Detailed
 * output formatting and argument parsing are covered in skills.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { coreMock } = vi.hoisted(() => ({
  coreMock: {
    ALL_AGENTS: [],
    applySkillUpdate: vi.fn(),
    applySkillUpdates: vi.fn(),
    checkSkillUpdate: vi.fn(),
    checkSkillUpdates: vi.fn(),
    detectAgents: vi.fn(() => []),
    ensureStoreScaffolding: vi.fn(async () => undefined),
    joinTeam: vi.fn(),
    pullTeam: vi.fn(),
    runShareAll: vi.fn(),
    teamStatus: vi.fn(),
  },
}));

vi.mock("plexus-agent-config-core", () => coreMock);

async function importBin(argv: string[]): Promise<void> {
  process.argv = [process.execPath, "/path/to/plexus", ...argv];
  await import("../src/bin.js");
}

function loggedText(log: ReturnType<typeof vi.spyOn>): string {
  return log.mock.calls
    .flat()
    .filter((value): value is string => typeof value === "string")
    .join("\n");
}

describe("plexus skills bin wiring", () => {
  beforeEach(() => {
    for (const value of Object.values(coreMock)) {
      if (vi.isMockFunction(value)) value.mockReset();
    }
    coreMock.detectAgents.mockReturnValue([]);
    coreMock.ensureStoreScaffolding.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.argv = process.argv.slice(0, 2);
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("dispatches `plexus skills check` to the skills command", async () => {
    coreMock.checkSkillUpdates.mockResolvedValue({
      checkedAt: "2026-12-16T00:00:00.000Z",
      skills: [],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await importBin(["skills", "check"]);

    await vi.waitFor(() => expect(coreMock.checkSkillUpdates).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith("No skills in the personal Plexus store."),
    );
  });

  it("dispatches `plexus skills update <id>` and prints the update result", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: true,
      id: "demo-skill",
      updated: true,
      commit: "2222222222222222222222222222222222222222",
      backup: "/tmp/backups/2026-12-16T00-00-00-000Z",
      results: [{ agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] }],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await importBin(["skills", "update", "demo-skill"]);

    await vi.waitFor(() =>
      expect(coreMock.applySkillUpdate).toHaveBeenCalledWith({ id: "demo-skill", force: false }),
    );
    await vi.waitFor(() => expect(loggedText(log)).toContain("Updated demo-skill"));
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("dispatches `plexus skills update --all --force`", async () => {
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
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await importBin(["skills", "update", "--all", "--force"]);

    await vi.waitFor(() =>
      expect(coreMock.applySkillUpdates).toHaveBeenCalledWith({ force: true }),
    );
    await vi.waitFor(() => expect(loggedText(log)).toContain("Updated demo-skill"));
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
  });

  it("exits 1 when a skill update is refused", async () => {
    coreMock.applySkillUpdate.mockResolvedValue({
      ok: false,
      id: "demo-skill",
      updated: false,
      code: "local-modified",
      error: 'Skill "demo-skill" has local modifications and was not overwritten.',
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await importBin(["skills", "update", "demo-skill"]);

    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(loggedText(log)).toContain("local modifications");
  });

  it("exits 1 when a skill update check fails", async () => {
    coreMock.checkSkillUpdate.mockResolvedValue({
      id: "missing-skill",
      name: "missing-skill",
      status: "error",
      tracked: false,
      localModified: false,
      updateAvailable: false,
      code: "not-found",
      error: 'Skill "missing-skill" was not found in the Plexus personal store.',
      checkedAt: "2026-12-16T00:00:00.000Z",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await importBin(["skills", "check", "missing-skill"]);

    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(loggedText(log)).toContain("not found");
  });
});
