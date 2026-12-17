import { NextResponse } from "next/server";
import {
  type SkillUpdateErrorCode,
  applySkillUpdate,
  applySkillUpdates,
  checkSkillUpdate,
  checkSkillUpdates,
} from "plexus-agent-config-core";

export const dynamic = "force-dynamic";

function statusForError(code: SkillUpdateErrorCode | undefined): number {
  switch (code) {
    case "not-found":
      return 404;
    case "local-modified":
      return 409;
    case "source-not-found":
    case "missing-skill-file":
    case "invalid-skill-file":
    case "invalid-source":
    case "no-source":
      return 422;
    case "upstream-error":
      return 502;
    case "sync-failed":
    case "store-error":
      return 500;
    default:
      return 400;
  }
}

/** GET /api/skills/updates[?id=<skill-id>] — check one or all personal skills. */
export async function GET(req: Request) {
  try {
    const id = new URL(req.url).searchParams.get("id")?.trim();
    if (id) {
      const check = await checkSkillUpdate(id);
      if (check.code === "not-found") {
        return NextResponse.json(
          { error: check.error ?? `Skill "${id}" was not found in the Plexus personal store.` },
          { status: 404 },
        );
      }
      return NextResponse.json({ checkedAt: check.checkedAt, skills: [check] });
    }
    return NextResponse.json(await checkSkillUpdates());
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

/**
 * POST /api/skills/updates
 * Body: { id: string, force?: boolean } → update one skill
 *    or { all: true, forceIds?: string[] } → update every eligible skill,
 *       force-overwriting only the skills whose local edits the user confirmed
 */
export async function POST(req: Request) {
  try {
    const raw: unknown = await req.json().catch(() => ({}));
    // Malformed JSON, `null`, arrays, and primitives are not valid request
    // bodies; normalize them to an empty object so validation returns 400
    // instead of a 500 from reading properties off `null`.
    const body = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as {
      id?: unknown;
      all?: unknown;
      force?: unknown;
      forceIds?: unknown;
    };

    if (body.force !== undefined && typeof body.force !== "boolean") {
      return NextResponse.json({ error: "force must be a boolean" }, { status: 400 });
    }
    const force = body.force === true;

    let forceIds: string[] = [];
    const hasForceIds = body.forceIds !== undefined;
    if (hasForceIds) {
      if (
        !Array.isArray(body.forceIds) ||
        body.forceIds.some((value) => typeof value !== "string" || value.trim().length === 0)
      ) {
        return NextResponse.json(
          { error: "forceIds must be an array of non-empty skill ids" },
          { status: 400 },
        );
      }
      forceIds = Array.from(new Set(body.forceIds.map((value) => value.trim())));
    }

    const hasId = typeof body.id === "string" && body.id.trim().length > 0;
    if (body.id !== undefined && !hasId) {
      return NextResponse.json({ error: "id must be a non-empty string" }, { status: 400 });
    }
    if (hasId && body.all === true) {
      return NextResponse.json({ error: "Pass either id or all: true, not both" }, { status: 400 });
    }
    if (hasForceIds && !(body.all === true && !hasId)) {
      return NextResponse.json({ error: "forceIds is only valid with all: true" }, { status: 400 });
    }

    if (hasId) {
      const result = await applySkillUpdate({ id: (body.id as string).trim(), force });
      return NextResponse.json(result, {
        status: result.ok ? 200 : statusForError(result.code),
      });
    }

    if (body.all !== true) {
      return NextResponse.json({ error: "Provide a skill id or all: true" }, { status: 400 });
    }
    if (force) {
      // Blanket force would let a stale check overwrite a clean skill that was
      // edited after the check. The browser path lists confirmed skills in
      // `forceIds`; per-skill `{ id, force: true }` remains available.
      return NextResponse.json(
        {
          error: "force is only allowed for a single skill; use forceIds to list confirmed skills",
        },
        { status: 400 },
      );
    }

    const result = await applySkillUpdates({ forceIds });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
