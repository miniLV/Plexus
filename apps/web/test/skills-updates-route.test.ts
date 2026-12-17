import { beforeEach, describe, expect, it, vi } from "vitest";

const { coreMock } = vi.hoisted(() => ({
  coreMock: {
    applySkillUpdate: vi.fn(),
    applySkillUpdates: vi.fn(),
    checkSkillUpdate: vi.fn(),
    checkSkillUpdates: vi.fn(),
  },
}));

// The route handlers are thin wrappers around core; mock core so these tests
// pin HTTP status mapping, request validation, and batch semantics.
vi.mock("plexus-agent-config-core", () => coreMock);

const { GET, POST } = await import("../app/api/skills/updates/route");

const CHECK = {
  id: "demo-skill",
  name: "Demo Skill",
  status: "update-available",
  tracked: true,
  localModified: false,
  updateAvailable: true,
  installedCommit: "1111111111111111111111111111111111111111",
  upstreamCommit: "2222222222222222222222222222222222222222",
  checkedAt: "2026-12-16T00:00:00.000Z",
};

function getRequest(query = ""): Request {
  return new Request(`http://localhost/api/skills/updates${query}`);
}

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/skills/updates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function rawPostRequest(body: string): Request {
  return new Request("http://localhost/api/skills/updates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(() => {
  for (const fn of Object.values(coreMock)) fn.mockReset();
});

describe("GET /api/skills/updates", () => {
  it("returns every skill check report", async () => {
    const report = { checkedAt: "2026-12-16T00:00:00.000Z", skills: [CHECK] };
    coreMock.checkSkillUpdates.mockResolvedValue(report);

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(report);
    expect(coreMock.checkSkillUpdates).toHaveBeenCalledTimes(1);
    expect(coreMock.checkSkillUpdate).not.toHaveBeenCalled();
  });

  it("checks a single skill, trimming the id query parameter", async () => {
    coreMock.checkSkillUpdate.mockResolvedValue(CHECK);

    const response = await GET(getRequest("?id=%20demo-skill%20"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      checkedAt: CHECK.checkedAt,
      skills: [CHECK],
    });
    expect(coreMock.checkSkillUpdate).toHaveBeenCalledWith("demo-skill");
    expect(coreMock.checkSkillUpdates).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown skill id", async () => {
    coreMock.checkSkillUpdate.mockResolvedValue({
      ...CHECK,
      id: "missing-skill",
      status: "error",
      tracked: false,
      updateAvailable: false,
      code: "not-found",
      error: 'Skill "missing-skill" was not found in the Plexus personal store.',
    });

    const response = await GET(getRequest("?id=missing-skill"));

    expect(response.status).toBe(404);
    expect(await readJson(response)).toEqual({
      error: 'Skill "missing-skill" was not found in the Plexus personal store.',
    });
  });

  it("returns the check payload for a non-fatal per-skill error", async () => {
    const failed = {
      ...CHECK,
      id: "broken-skill",
      status: "error",
      code: "upstream-error",
      error: "rate limited",
      updateAvailable: false,
    };
    coreMock.checkSkillUpdate.mockResolvedValue(failed);

    const response = await GET(getRequest("?id=broken-skill"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      checkedAt: failed.checkedAt,
      skills: [failed],
    });
  });

  it("lists all skills when the id query parameter is empty", async () => {
    const report = { checkedAt: "2026-12-16T00:00:00.000Z", skills: [] };
    coreMock.checkSkillUpdates.mockResolvedValue(report);

    const response = await GET(getRequest("?id=%20"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(report);
    expect(coreMock.checkSkillUpdate).not.toHaveBeenCalled();
  });

  it("returns 500 when the core check throws", async () => {
    coreMock.checkSkillUpdates.mockRejectedValue(new Error("store exploded"));

    const response = await GET(getRequest());

    expect(response.status).toBe(500);
    expect(await readJson(response)).toEqual({ error: "store exploded" });
  });

  it("returns 500 when a single-skill check throws", async () => {
    coreMock.checkSkillUpdate.mockRejectedValue(new Error("store exploded"));

    const response = await GET(getRequest("?id=demo-skill"));

    expect(response.status).toBe(500);
    expect(await readJson(response)).toEqual({ error: "store exploded" });
  });
});

describe("POST /api/skills/updates validation", () => {
  it("rejects malformed JSON without calling core", async () => {
    const response = await POST(rawPostRequest("{not valid json"));

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({ error: expect.any(String) });
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("rejects JSON bodies that are not objects", async () => {
    for (const body of [null, [], "demo-skill", 42]) {
      const response = await POST(postRequest(body));
      expect(response.status).toBe(400);
      expect(await readJson(response)).toMatchObject({ error: expect.any(String) });
    }
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("rejects a body without an id or all: true", async () => {
    const response = await POST(postRequest({}));

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({ error: "Provide a skill id or all: true" });
  });

  it("rejects empty, whitespace-only, and non-string ids", async () => {
    for (const id of ["", "   ", 42, null, false]) {
      const response = await POST(postRequest({ id }));
      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({ error: "id must be a non-empty string" });
    }
  });

  it("rejects passing both an id and all: true", async () => {
    const response = await POST(postRequest({ id: "demo-skill", all: true }));

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({ error: "Pass either id or all: true, not both" });
  });

  it("rejects non-boolean force values before calling core", async () => {
    for (const body of [
      { id: "demo-skill", force: "yes" },
      { id: "demo-skill", force: 1 },
      { all: true, force: "true" },
    ]) {
      const response = await POST(postRequest(body));
      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({ error: "force must be a boolean" });
    }
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("rejects malformed forceIds before calling core", async () => {
    for (const forceIds of ["edited-skill", [1], [""], ["   "], [null]]) {
      const response = await POST(postRequest({ all: true, forceIds }));

      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({
        error: "forceIds must be an array of non-empty skill ids",
      });
    }
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });

  it("rejects forceIds without all: true", async () => {
    for (const body of [
      { id: "demo-skill", forceIds: ["demo-skill"] },
      { forceIds: ["demo-skill"] },
    ]) {
      const response = await POST(postRequest(body));

      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({
        error: "forceIds is only valid with all: true",
      });
    }
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
  });
});

describe("POST /api/skills/updates single update", () => {
  it("trims the id and passes force through to core", async () => {
    const result = { ok: true, id: "demo-skill", updated: true, commit: "222" };
    coreMock.applySkillUpdate.mockResolvedValue(result);

    const clean = await POST(postRequest({ id: " demo-skill " }));
    expect(clean.status).toBe(200);
    expect(await clean.json()).toEqual(result);
    expect(coreMock.applySkillUpdate).toHaveBeenLastCalledWith({
      id: "demo-skill",
      force: false,
    });

    const forced = await POST(postRequest({ id: "demo-skill", force: true }));
    expect(forced.status).toBe(200);
    expect(coreMock.applySkillUpdate).toHaveBeenLastCalledWith({
      id: "demo-skill",
      force: true,
    });
  });

  it.each([
    ["not-found", 404],
    ["local-modified", 409],
    ["source-not-found", 422],
    ["missing-skill-file", 422],
    ["invalid-skill-file", 422],
    ["invalid-source", 422],
    ["no-source", 422],
    ["upstream-error", 502],
    ["sync-failed", 500],
    ["store-error", 500],
    ["unknown-code", 400],
    [undefined, 400],
  ])("maps a failed update with code %s to HTTP %i", async (code, status) => {
    const result = {
      ok: false,
      id: "demo-skill",
      updated: code === "sync-failed",
      ...(code ? { code } : {}),
      error: "failed",
    };
    coreMock.applySkillUpdate.mockResolvedValue(result);

    const response = await POST(postRequest({ id: "demo-skill" }));

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(result);
  });

  it("returns 200 for a successful no-op update", async () => {
    const result = { ok: true, id: "demo-skill", updated: false, commit: "111" };
    coreMock.applySkillUpdate.mockResolvedValue(result);

    const response = await POST(postRequest({ id: "demo-skill" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
  });

  it("returns 500 when the single update throws", async () => {
    coreMock.applySkillUpdate.mockRejectedValue(new Error("store exploded"));

    const response = await POST(postRequest({ id: "demo-skill" }));

    expect(response.status).toBe(500);
    expect(await readJson(response)).toEqual({ error: "store exploded" });
  });
});

describe("POST /api/skills/updates update all", () => {
  it("returns 200 with the batch payload even when some skills fail", async () => {
    const result = {
      ok: false,
      updated: 1,
      unchanged: 0,
      failed: 1,
      results: [
        { ok: true, id: "demo-skill", updated: true, commit: "222" },
        { ok: false, id: "broken-skill", updated: false, code: "source-not-found" },
      ],
      skipped: [{ id: "manual-skill", name: "Manual", reason: "no-source", message: "untracked" }],
    };
    coreMock.applySkillUpdates.mockResolvedValue(result);

    const response = await POST(postRequest({ all: true }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(coreMock.applySkillUpdates).toHaveBeenCalledWith({ forceIds: [] });
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
  });

  it("passes explicit forceIds through to the batch update", async () => {
    const result = { ok: true, updated: 1, unchanged: 0, failed: 0, results: [], skipped: [] };
    coreMock.applySkillUpdates.mockResolvedValue(result);

    const response = await POST(
      postRequest({ all: true, forceIds: [" edited-skill ", "edited-skill", "fresh-skill"] }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(coreMock.applySkillUpdates).toHaveBeenCalledWith({
      forceIds: ["edited-skill", "fresh-skill"],
    });
  });

  it("rejects blanket force on the batch update", async () => {
    const response = await POST(postRequest({ all: true, force: true }));

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({
      error: expect.stringMatching(/forceIds|single skill/i),
    });
    expect(coreMock.applySkillUpdates).not.toHaveBeenCalled();
    expect(coreMock.applySkillUpdate).not.toHaveBeenCalled();
  });

  it("returns 500 when the batch update throws", async () => {
    coreMock.applySkillUpdates.mockRejectedValue(new Error("store exploded"));

    const response = await POST(postRequest({ all: true }));

    expect(response.status).toBe(500);
    expect(await readJson(response)).toEqual({ error: "store exploded" });
  });
});
