/**
 * `plexus start` accepts the flags the desktop shell uses so it can run the
 * existing dashboard server on a loopback-only address and force development
 * mode even when a production build is present.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { spawnMock, coreMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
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

vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("plexus-agent-config-core", () => coreMock);

describe("plexus start flags", () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.resetModules();
    process.argv = [...process.argv.slice(0, 2), "start"];
  });

  it("forwards --dev and --host to the Next.js process", async () => {
    spawnMock.mockReturnValue({ on: vi.fn() });
    process.argv = [
      process.execPath,
      "/path/to/plexus",
      "start",
      "7778",
      "--dev",
      "--host",
      "127.0.0.1",
    ];

    await import("../src/bin.js");
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());

    const [, args] = spawnMock.mock.calls[0];
    expect(args).toContain("dev");
    expect(args).not.toContain("start");
    expect(args).toContain("-p");
    expect(args[args.indexOf("-p") + 1]).toBe("7778");
    expect(args).toContain("-H");
    expect(args[args.indexOf("-H") + 1]).toBe("127.0.0.1");
  });
});
