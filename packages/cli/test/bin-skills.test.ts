/**
 * Wiring test: `plexus skills ...` must dispatch through bin.ts into the
 * skills command module. Exit-code behavior is covered in skills.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("plexus skills bin wiring", () => {
  afterEach(() => {
    process.argv = process.argv.slice(0, 2);
    vi.restoreAllMocks();
  });

  it("dispatches `plexus skills check` to the skills command", async () => {
    coreMock.checkSkillUpdates.mockResolvedValue({
      checkedAt: "2026-12-16T00:00:00.000Z",
      skills: [],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [process.execPath, "/path/to/plexus", "skills", "check"];

    await import("../src/bin.js");

    await vi.waitFor(() => expect(coreMock.checkSkillUpdates).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith("No skills in the personal Plexus store."),
    );
  });
});
