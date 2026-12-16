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
 *    or { all: true, force?: boolean }  → update every eligible skill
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
    };

    if (body.force !== undefined && typeof body.force !== "boolean") {
      return NextResponse.json({ error: "force must be a boolean" }, { status: 400 });
    }
    const force = body.force === true;

    const hasId = typeof body.id === "string" && body.id.trim().length > 0;
    if (body.id !== undefined && !hasId) {
      return NextResponse.json({ error: "id must be a non-empty string" }, { status: 400 });
    }
    if (hasId && body.all === true) {
      return NextResponse.json({ error: "Pass either id or all: true, not both" }, { status: 400 });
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

    const result = await applySkillUpdates({ force });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
