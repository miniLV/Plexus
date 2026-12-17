import fs from "node:fs/promises";
import path from "node:path";
import { type Page, expect } from "@playwright/test";
import {
  WEB_BUILD_ARTIFACTS,
  assertBuildArtifacts,
  repoRootFromSupport,
} from "../support/build-guard.js";
import { type TempHome, createTempHome } from "../support/env.js";
import { type NextServerHandle, startNextServer } from "../support/next-server.js";

type CoreModule = typeof import("plexus-agent-config-core");

export const C1 = "1111111111111111111111111111111111111111";
export const C2 = "2222222222222222222222222222222222222222";
export const CHECKED_AT = "2026-12-16T00:00:00.000Z";

export type SeedStatus = "update-available" | "modified" | "up-to-date" | "no-source" | "error";

export interface SeedSpec {
  id: string;
  name: string;
  status: SeedStatus;
  /** Error text used when `status` is `"error"`. */
  error?: string;
  /** Marks a tracked error row as locally modified (used for check-failed + edits). */
  localModified?: boolean;
}

/** Shape of the mocked `/api/skills/updates` check payload consumed by the UI. */
export interface UpdateCheckFixture {
  id: string;
  name: string;
  status: SeedStatus;
  tracked: boolean;
  localModified: boolean;
  updateAvailable: boolean;
  installedCommit?: string;
  upstreamCommit?: string;
  upstreamRef?: string;
  source?: {
    provider: "github";
    repo: string;
    ref: string;
    commit: string;
    path: string;
    installedAt: string;
    fingerprint: string;
  };
  code?: string;
  error?: string;
  checkedAt: string;
}

export interface WebHarness {
  home: string;
  baseUrl: string;
  core: CoreModule;
  /** Reset the isolated store and seed the given skills; returns initial update checks. */
  seed(specs: SeedSpec[]): Promise<UpdateCheckFixture[]>;
  stop(): Promise<void>;
}

/**
 * Bind `plexus-agent-config-core` to the temporary HOME.
 *
 * Core path constants are computed from `os.homedir()` at module load, so HOME
 * must point at the temp dir for the import only. The worker environment is
 * restored immediately afterwards so Playwright's own cache/browser lookups are
 * unaffected.
 */
async function loadCoreForHome(home: string): Promise<CoreModule> {
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    const core = (await import("plexus-agent-config-core")) as CoreModule;
    if (!core.PLEXUS_PATHS.root.startsWith(home)) {
      throw new Error(
        `plexus-agent-config-core was already loaded with HOME=${core.PLEXUS_PATHS.root}. Web E2E expects a fresh worker so it can bind to its temporary HOME.`,
      );
    }
    return core;
  } finally {
    if (previousHome === undefined) Reflect.deleteProperty(process.env, "HOME");
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) Reflect.deleteProperty(process.env, "USERPROFILE");
    else process.env.USERPROFILE = previousUserProfile;
  }
}

async function resetStore(home: string): Promise<void> {
  await fs.rm(path.join(home, ".config", "plexus"), { recursive: true, force: true });
  await fs.rm(path.join(home, ".claude"), { recursive: true, force: true });
  await fs.rm(path.join(home, ".codex"), { recursive: true, force: true });
  await fs.rm(path.join(home, ".claude.json"), { force: true });
  // The dashboard runs with PLEXUS_DETECT_CONFIG_ONLY=1 and only checks config
  // roots, so creating ~/.claude and ~/.codex makes both agent columns render.
  await fs.mkdir(path.join(home, ".claude"), { recursive: true });
  await fs.mkdir(path.join(home, ".codex"), { recursive: true });
}

async function seedSkill(core: CoreModule, home: string, spec: SeedSpec): Promise<void> {
  await core.writeSkill({
    id: spec.id,
    name: spec.name,
    description: `${spec.name} seeded for the browser-level Skills update test`,
    body: `# ${spec.name}\n\nSeeded instructions.\n`,
    layer: "personal",
    enabledAgents: [...core.ALL_AGENTS],
  });
  if (spec.status === "no-source") return;

  const dir = path.join(home, ".config", "plexus", "personal", "skills", spec.id);
  const fingerprint = await core.computeSkillBundleFingerprint(dir);
  await core.writeSkillSourceMetadata("personal", spec.id, {
    provider: "github",
    repo: `acme/${spec.id}`,
    ref: "main",
    commit: C1,
    path: "SKILL.md",
    installedAt: "2026-12-01T00:00:00.000Z",
    fingerprint,
  });
  if (spec.status === "modified" || spec.localModified === true) {
    await fs.appendFile(
      path.join(dir, "SKILL.md"),
      "\nLocal edit that must not be overwritten without confirmation.\n",
      "utf8",
    );
  }
}

export function checkFixtureFor(spec: SeedSpec): UpdateCheckFixture {
  if (spec.status === "no-source") {
    return {
      id: spec.id,
      name: spec.name,
      status: "no-source",
      tracked: false,
      localModified: false,
      updateAvailable: false,
      checkedAt: CHECKED_AT,
    };
  }
  const modified = spec.status === "modified" || spec.localModified === true;
  const upstreamMoved = spec.status === "update-available" || spec.status === "modified";
  const source = {
    provider: "github" as const,
    repo: `acme/${spec.id}`,
    ref: "main",
    commit: C1,
    path: "SKILL.md",
    installedAt: "2026-12-01T00:00:00.000Z",
    fingerprint: "seeded-fingerprint",
  };
  if (spec.status === "error") {
    return {
      id: spec.id,
      name: spec.name,
      status: "error",
      tracked: true,
      localModified: modified,
      updateAvailable: false,
      installedCommit: C1,
      source,
      code: "upstream-error",
      error: spec.error ?? "Simulated upstream check failure",
      checkedAt: CHECKED_AT,
    };
  }
  return {
    id: spec.id,
    name: spec.name,
    status: spec.status,
    tracked: true,
    localModified: modified,
    updateAvailable: upstreamMoved,
    installedCommit: C1,
    upstreamCommit: upstreamMoved ? C2 : C1,
    upstreamRef: "main",
    source,
    checkedAt: CHECKED_AT,
  };
}

export async function startWebHarness(): Promise<WebHarness> {
  const repoRoot = repoRootFromSupport();
  assertBuildArtifacts(repoRoot, WEB_BUILD_ARTIFACTS);
  const tempHome: TempHome = await createTempHome("web");
  const core = await loadCoreForHome(tempHome.dir);
  const server: NextServerHandle = await startNextServer(repoRoot, tempHome.dir);

  return {
    home: tempHome.dir,
    baseUrl: server.baseUrl,
    core,
    async seed(specs: SeedSpec[]): Promise<UpdateCheckFixture[]> {
      await resetStore(tempHome.dir);
      for (const spec of specs) await seedSkill(core, tempHome.dir, spec);
      return specs.map((spec) => checkFixtureFor(spec));
    },
    async stop(): Promise<void> {
      await server.stop();
      await tempHome.cleanup();
    },
  };
}

export interface MockResponse {
  status: number;
  body: unknown;
}

export interface UpdateMockState {
  checks: UpdateCheckFixture[];
  posts: Record<string, unknown>[];
  getCount: number;
  failGetRemaining: number;
  setChecks(checks: UpdateCheckFixture[]): void;
  replaceCheck(id: string, patch: Partial<UpdateCheckFixture>): void;
}

export interface UpdateMockOptions {
  checks: UpdateCheckFixture[];
  /**
   * Handle a POST body. Mutate `state.checks` before returning to simulate the
   * refresh after an update. Without a handler, POSTs fail loudly.
   */
  onPost?: (body: Record<string, unknown>, state: UpdateMockState) => MockResponse;
  /** Fail the first N GETs with a 500 (for the check-failure/Retry flow). */
  failGetTimes?: number;
  getError?: string;
}

/**
 * Intercept ONLY `/api/skills/updates` in the browser. The page, `/skills` SSR,
 * `/api/skills/effective`, and the temporary Plexus store are all real; no
 * request ever reaches GitHub.
 */
export async function installUpdatesMock(
  page: Page,
  options: UpdateMockOptions,
): Promise<UpdateMockState> {
  const state: UpdateMockState = {
    checks: [...options.checks],
    posts: [],
    getCount: 0,
    failGetRemaining: options.failGetTimes ?? 0,
    setChecks(checks) {
      state.checks = [...checks];
    },
    replaceCheck(id, patch) {
      state.checks = state.checks.map((check) =>
        check.id === id ? { ...check, ...patch } : check,
      );
    },
  };

  await page.route(/\/api\/skills\/updates(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      state.getCount += 1;
      if (state.failGetRemaining > 0) {
        state.failGetRemaining -= 1;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: options.getError ?? "Simulated update check failure" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ checkedAt: CHECKED_AT, skills: state.checks }),
      });
      return;
    }
    if (request.method() === "POST") {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      state.posts.push(body);
      if (!options.onPost) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: `Unexpected POST ${JSON.stringify(body)}` }),
        });
        return;
      }
      const response = options.onPost(body, state);
      await route.fulfill({
        status: response.status,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
      return;
    }
    await route.continue();
  });

  return state;
}

export interface DialogRecorder {
  messages: string[];
  actions: string[];
}

/** Record and answer `window.confirm` dialogs (Playwright auto-dismisses by default). */
export function recordDialogs(
  page: Page,
  decisions: Array<"accept" | "dismiss"> = [],
): DialogRecorder {
  const recorder: DialogRecorder = { messages: [], actions: [] };
  page.on("dialog", async (dialog) => {
    const decision = decisions.shift() ?? "accept";
    recorder.messages.push(dialog.message());
    recorder.actions.push(decision);
    if (decision === "accept") await dialog.accept();
    else await dialog.dismiss();
  });
  return recorder;
}

export function skillRow(page: Page, name: string) {
  return page.getByRole("row", { name: new RegExp(name) });
}

/** Open /skills and wait until the update check request has settled. */
export async function openSkillsPage(page: Page, baseUrl: string): Promise<void> {
  await page.goto(`${baseUrl}/skills`);
  await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
  await expect(page.getByText("Checking market sources for updates…")).toHaveCount(0);
}

export function feedbackOutput(page: Page) {
  return page.locator("output");
}

/** Wait long enough to catch a POST that should never have been sent. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
}
