import { expect, test } from "@playwright/test";
import {
  C1,
  C2,
  type SeedSpec,
  type WebHarness,
  feedbackOutput,
  installUpdatesMock,
  openSkillsPage,
  recordDialogs,
  settle,
  skillRow,
  startWebHarness,
} from "./harness.js";

/**
 * Browser-level coverage for the Skills update flow on `/skills` and the MCP
 * agent-overrides flow on `/mcp`.
 *
 * The pages, SSR, `/api/skills/effective`, `/api/mcp/effective`, and the
 * temporary Plexus store are real. Only `/api/skills/updates` is intercepted
 * in the browser, so statuses and update outcomes come from a controlled
 * fixture and never touch GitHub. Both suites share one harness because the
 * core module binds its store path to the worker's temporary HOME at import.
 */

const FRESH: SeedSpec = { id: "fresh-skill", name: "Fresh Skill", status: "update-available" };
const EDITED: SeedSpec = { id: "edited-skill", name: "Edited Skill", status: "modified" };
const CURRENT: SeedSpec = { id: "current-skill", name: "Current Skill", status: "up-to-date" };
const MANUAL: SeedSpec = { id: "manual-skill", name: "Manual Skill", status: "no-source" };

const BACKUP_PATH = "/tmp/plexus-e2e-backups/2026-12-16T00-00-00-000Z";
const SYNC_RESULTS = [
  { agent: "claude-code", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
  { agent: "codex", applied: { mcp: 0, skills: 1 }, warnings: [], errors: [] },
];

let harness: WebHarness | undefined;

test.beforeAll(async () => {
  harness = await startWebHarness();
});

test.afterAll(async () => {
  await harness?.stop();
  harness = undefined;
});

test.describe("Skills update flow (browser)", () => {
  test("renders all update statuses, summary counts, and per-row actions", async ({ page }) => {
    const externalRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.hostname !== "127.0.0.1" &&
        url.hostname !== "localhost"
      ) {
        externalRequests.push(request.url());
      }
    });

    const checks = await harness!.seed([FRESH, EDITED, CURRENT, MANUAL]);
    await installUpdatesMock(page, { checks });
    await openSkillsPage(page, harness!.baseUrl);

    const fresh = skillRow(page, "Fresh Skill");
    const edited = skillRow(page, "Edited Skill");
    const current = skillRow(page, "Current Skill");
    const manual = skillRow(page, "Manual Skill");

    // Per-agent checkboxes are hidden behind the Agent overrides toggle.
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Codex", exact: true })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Current", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Latest", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Agent overrides/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    await expect(fresh.getByText("Update available", { exact: true })).toBeVisible();
    await expect(edited.getByText("Local modified", { exact: true })).toBeVisible();
    await expect(edited.getByText("Update available", { exact: true })).toBeVisible();
    await expect(current.getByText("Up to date", { exact: true })).toBeVisible();
    await expect(manual.getByText("Untracked", { exact: true })).toBeVisible();

    // Current and latest versions are separate columns; status sits beneath the version.
    await expect(fresh.getByRole("cell").nth(2)).toContainText("1111111");
    await expect(fresh.getByRole("cell").nth(3)).toContainText("2222222");
    await expect(edited.getByRole("cell").nth(2)).toContainText("1111111");
    await expect(edited.getByRole("cell").nth(2)).toContainText("Local modified");
    await expect(edited.getByRole("cell").nth(3)).toContainText("2222222");
    await expect(current.getByRole("cell").nth(2)).toContainText("1111111");
    await expect(current.getByRole("cell").nth(3)).toContainText("1111111");
    await expect(manual.getByRole("cell").nth(2)).toContainText("—");
    await expect(manual.getByRole("cell").nth(3)).toContainText("—");
    await expect(manual).toContainText("No market source");

    await expect(page.getByText("1 update available", { exact: true })).toBeVisible();
    await expect(page.getByText("1 locally modified", { exact: true })).toBeVisible();
    await expect(page.getByText("1 up to date", { exact: true })).toBeVisible();
    await expect(page.getByText("1 untracked", { exact: true })).toBeVisible();

    const freshButton = page.getByRole("button", { name: "Update skill fresh-skill" });
    const editedButton = page.getByRole("button", { name: "Update skill edited-skill" });
    await expect(freshButton).toBeVisible();
    await expect(freshButton).toHaveText("Update");
    await expect(editedButton).toBeVisible();
    await expect(editedButton).toHaveText("Update…");
    await expect(page.getByRole("button", { name: "Update skill current-skill" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Update skill manual-skill" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Update all (2)" })).toBeEnabled();

    // The flow is fully local: nothing reaches GitHub or any external host.
    expect(externalRequests).toEqual([]);
  });

  test("keeps agent overrides collapsed until expanded, then remembers custom config", async ({
    page,
  }) => {
    const checks = await harness!.seed([CURRENT, FRESH]);
    await installUpdatesMock(page, { checks });
    await openSkillsPage(page, harness!.baseUrl);

    const toggle = page.getByRole("button", { name: /Agent overrides/ });
    const currentRow = skillRow(page, "Current Skill");
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(currentRow.locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();

    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Codex", exact: true })).toBeVisible();
    await expect(
      page.getByText("Per-agent overrides are advanced.", { exact: false }),
    ).toBeVisible();
    const claude = currentRow.locator('input[type="checkbox"]').first();
    await expect(claude).toBeChecked();

    // The checkbox is controlled and only updates after the toggle API reloads
    // the row, so click and wait rather than using Playwright's synchronous uncheck.
    await claude.click();
    await expect(currentRow.locator('input[type="checkbox"]').first()).not.toBeChecked();
    await expect(page.getByRole("button", { name: /Agent overrides \(1\)/ })).toBeVisible();

    await toggle.click();
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(currentRow.getByText("Custom", { exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await page.reload();
    await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
    await expect(page.getByText("Checking market sources for updates…")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Agent overrides \(1\)/ })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(
      skillRow(page, "Current Skill").getByText("Custom", { exact: true }),
    ).toBeVisible();
  });

  test("updates a clean skill without confirmation and refreshes its status", async ({ page }) => {
    const checks = await harness!.seed([FRESH, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (body, state) => {
        if (body.id === "fresh-skill" && body.force === undefined) {
          state.replaceCheck("fresh-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          return {
            status: 200,
            body: {
              ok: true,
              id: "fresh-skill",
              updated: true,
              commit: C2,
              backup: BACKUP_PATH,
              results: SYNC_RESULTS,
            },
          };
        }
        return { status: 400, body: { error: `Unexpected POST ${JSON.stringify(body)}` } };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update skill fresh-skill" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Updated Fresh Skill (fresh-skill) to 2222222.",
    );
    await expect(feedbackOutput(page)).toContainText("Synced 2 agents.");
    await expect(feedbackOutput(page)).toContainText("Previous version backed up.");
    expect(mock.posts).toEqual([{ id: "fresh-skill" }]);
    expect(dialogs.messages).toEqual([]);

    // The page re-checks updates and reloads effective rows after an update.
    await expect(
      skillRow(page, "Fresh Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("2 up to date", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Update all", exact: true })).toBeDisabled();
    expect(mock.getCount).toBe(2);
  });

  test("requires confirmation before overwriting a locally modified skill", async ({ page }) => {
    const checks = await harness!.seed([EDITED, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page, ["accept"]);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (body, state) => {
        if (body.id === "edited-skill" && body.force === true) {
          state.replaceCheck("edited-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          return {
            status: 200,
            body: {
              ok: true,
              id: "edited-skill",
              updated: true,
              commit: C2,
              backup: BACKUP_PATH,
              results: SYNC_RESULTS,
            },
          };
        }
        return { status: 400, body: { error: `Unexpected POST ${JSON.stringify(body)}` } };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update skill edited-skill" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Updated Edited Skill (edited-skill) to 2222222.",
    );
    expect(dialogs.messages).toHaveLength(1);
    expect(dialogs.messages[0]).toContain(
      '"Edited Skill (edited-skill)" has local modifications, and the upstream source has newer changes.',
    );
    expect(dialogs.messages[0]).toContain("Plexus saves a backup first");
    expect(dialogs.actions).toEqual(["accept"]);
    expect(mock.posts).toEqual([{ id: "edited-skill", force: true }]);
    await expect(
      skillRow(page, "Edited Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
  });

  test("keeps local edits untouched when the confirmation is dismissed", async ({ page }) => {
    const checks = await harness!.seed([EDITED, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page, ["dismiss"]);
    const mock = await installUpdatesMock(page, { checks });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update skill edited-skill" }).click();
    await expect(page.getByRole("button", { name: "Update skill edited-skill" })).toBeEnabled();
    await settle();

    expect(dialogs.messages).toHaveLength(1);
    expect(dialogs.actions).toEqual(["dismiss"]);
    expect(mock.posts).toEqual([]);
    await expect(feedbackOutput(page)).toHaveCount(0);
    await expect(
      skillRow(page, "Edited Skill").getByText("Local modified", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Update all (1)" })).toBeEnabled();
  });

  test("updates all eligible skills without confirmation when every row is clean", async ({
    page,
  }) => {
    const checks = await harness!.seed([FRESH, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (body, state) => {
        if (body.all === true && body.force !== true) {
          state.replaceCheck("fresh-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          return {
            status: 200,
            body: {
              ok: true,
              updated: 1,
              unchanged: 1,
              failed: 0,
              results: [
                { ok: true, id: "fresh-skill", updated: true, commit: C2 },
                { ok: true, id: "current-skill", updated: false, commit: C1 },
              ],
              skipped: [
                {
                  id: "manual-skill",
                  name: "Manual Skill",
                  reason: "no-source",
                  message: "untracked",
                },
              ],
            },
          };
        }
        return { status: 400, body: { error: `Unexpected POST ${JSON.stringify(body)}` } };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update all (1)" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Updated 1 skill · 1 up to date · 0 skipped (local modifications) · 1 untracked skipped.",
    );
    expect(mock.posts).toEqual([{ all: true }]);
    expect(dialogs.messages).toEqual([]);
    await expect(
      skillRow(page, "Fresh Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("2 up to date", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Update all", exact: true })).toBeDisabled();
  });

  test("confirms a force Update all when locally modified skills are included", async ({
    page,
  }) => {
    const checks = await harness!.seed([FRESH, EDITED, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page, ["accept"]);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (body, state) => {
        if (body.all === true && Array.isArray(body.forceIds)) {
          state.replaceCheck("fresh-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          state.replaceCheck("edited-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          return {
            status: 200,
            body: {
              ok: true,
              updated: 2,
              unchanged: 1,
              failed: 0,
              results: [
                { ok: true, id: "edited-skill", updated: true, commit: C2 },
                { ok: true, id: "fresh-skill", updated: true, commit: C2 },
                { ok: true, id: "current-skill", updated: false, commit: C1 },
              ],
              skipped: [
                {
                  id: "manual-skill",
                  name: "Manual Skill",
                  reason: "no-source",
                  message: "untracked",
                },
              ],
            },
          };
        }
        return { status: 400, body: { error: `Unexpected POST ${JSON.stringify(body)}` } };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update all (2)" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Updated 2 skills · 1 up to date · 0 skipped (local modifications) · 1 untracked skipped.",
    );
    expect(dialogs.messages).toHaveLength(1);
    expect(dialogs.messages[0]).toContain("Local modifications will be overwritten in:");
    expect(dialogs.messages[0]).toContain("Edited Skill (edited-skill)");
    expect(dialogs.actions).toEqual(["accept"]);
    // Only the skill whose local edits the dialog named is force-overwritten;
    // the clean skill (`fresh-skill`) is deliberately absent from forceIds.
    expect(mock.posts).toEqual([{ all: true, forceIds: ["edited-skill"] }]);
    await expect(
      skillRow(page, "Fresh Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
    await expect(
      skillRow(page, "Edited Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Update all", exact: true })).toBeDisabled();
  });

  test("does not overwrite a clean skill that becomes modified after the check", async ({
    page,
  }) => {
    const checks = await harness!.seed([FRESH, EDITED, CURRENT, MANUAL]);
    const dialogs = recordDialogs(page, ["accept"]);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (body, state) => {
        if (body.all === true && Array.isArray(body.forceIds)) {
          // Confirming "Update all" only confirms the locally modified rows the
          // dialog named. If a row that looked clean at check time is now
          // modified, it must not appear in forceIds and the server skips it.
          if (body.forceIds.includes("fresh-skill")) {
            return { status: 400, body: { error: "fresh-skill was not confirmed" } };
          }
          state.replaceCheck("fresh-skill", {
            status: "modified",
            localModified: true,
            updateAvailable: true,
            installedCommit: C1,
            upstreamCommit: C2,
          });
          state.replaceCheck("edited-skill", {
            status: "up-to-date",
            localModified: false,
            updateAvailable: false,
            installedCommit: C2,
            upstreamCommit: C2,
          });
          return {
            status: 200,
            body: {
              ok: true,
              updated: 1,
              unchanged: 0,
              failed: 0,
              results: [{ ok: true, id: "edited-skill", updated: true, commit: C2 }],
              skipped: [
                {
                  id: "fresh-skill",
                  name: "Fresh Skill",
                  reason: "local-modified",
                  message: 'Skill "fresh-skill" has local modifications and was not overwritten.',
                },
                {
                  id: "manual-skill",
                  name: "Manual Skill",
                  reason: "no-source",
                  message: "untracked",
                },
              ],
            },
          };
        }
        return { status: 400, body: { error: `Unexpected POST ${JSON.stringify(body)}` } };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update all (2)" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Updated 1 skill · 0 up to date · 1 skipped (local modifications) · 1 untracked skipped.",
    );
    await expect(feedbackOutput(page)).toContainText("Fresh Skill — skipped (local modifications)");
    expect(dialogs.messages).toHaveLength(1);
    expect(dialogs.messages[0]).not.toContain("Fresh Skill");
    expect(dialogs.messages[0]).toContain("Edited Skill (edited-skill)");
    expect(dialogs.actions).toEqual(["accept"]);
    expect(mock.posts).toEqual([{ all: true, forceIds: ["edited-skill"] }]);
    // The row that changed after the check is reported as locally modified and
    // remains protected rather than being silently overwritten.
    await expect(
      skillRow(page, "Fresh Skill").getByText("Local modified", { exact: true }),
    ).toBeVisible();
    await expect(
      skillRow(page, "Edited Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
  });

  test("shows a check-failure banner and retries the update check", async ({ page }) => {
    const checks = await harness!.seed([FRESH, CURRENT, MANUAL]);
    const mock = await installUpdatesMock(page, {
      checks,
      failGetTimes: 1,
      getError: "Simulated update check failure",
    });

    await openSkillsPage(page, harness!.baseUrl);

    await expect(page.getByText("Could not check skill updates.")).toBeVisible();
    await expect(page.getByText("Simulated update check failure")).toBeVisible();
    await expect(page.getByText("Check failed", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Update skill fresh-skill" })).toHaveCount(0);

    await page.getByRole("button", { name: "Retry" }).click();

    await expect(
      skillRow(page, "Fresh Skill").getByText("Update available", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Could not check skill updates.")).toHaveCount(0);
    expect(mock.getCount).toBe(2);
  });

  test("shows check-failed rows for upstream check errors without offering an update", async ({
    page,
  }) => {
    const broken: SeedSpec = {
      id: "broken-skill",
      name: "Broken Skill",
      status: "error",
      error: "Simulated upstream failure",
    };
    const checks = await harness!.seed([broken, CURRENT, MANUAL]);
    await installUpdatesMock(page, { checks });

    await openSkillsPage(page, harness!.baseUrl);

    const brokenRow = skillRow(page, "Broken Skill");
    await expect(brokenRow.getByText("Check failed", { exact: true })).toBeVisible();
    await expect(brokenRow.getByText("Simulated upstream failure", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Update skill broken-skill" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Update all", exact: true })).toBeDisabled();
  });

  test("reports a failed update POST without losing the row status", async ({ page }) => {
    const checks = await harness!.seed([FRESH, CURRENT, MANUAL]);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: () => ({ status: 500, body: { error: "Simulated update failure" } }),
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update skill fresh-skill" }).click();

    await expect(feedbackOutput(page)).toContainText("Could not update Fresh Skill (fresh-skill).");
    await expect(feedbackOutput(page)).toContainText("Simulated update failure");
    expect(mock.posts).toEqual([{ id: "fresh-skill" }]);
    await expect(
      skillRow(page, "Fresh Skill").getByText("Update available", { exact: true }),
    ).toBeVisible();
  });

  test("reports a post-write sync failure with the saved backup", async ({ page }) => {
    const checks = await harness!.seed([FRESH, CURRENT, MANUAL]);
    const mock = await installUpdatesMock(page, {
      checks,
      onPost: (_body, state) => {
        state.replaceCheck("fresh-skill", {
          status: "up-to-date",
          localModified: false,
          updateAvailable: false,
          installedCommit: C2,
          upstreamCommit: C2,
        });
        return {
          status: 500,
          body: {
            ok: false,
            id: "fresh-skill",
            updated: true,
            commit: C2,
            backup: BACKUP_PATH,
            code: "sync-failed",
            error:
              "Updated the skill in the Plexus store, but syncing some agents failed: codex: disk full",
            results: [
              {
                agent: "claude-code",
                applied: { mcp: 0, skills: 1 },
                warnings: [],
                errors: [],
              },
              {
                agent: "codex",
                applied: { mcp: 0, skills: 0 },
                warnings: [],
                errors: ["disk full"],
              },
            ],
          },
        };
      },
    });

    await openSkillsPage(page, harness!.baseUrl);
    await page.getByRole("button", { name: "Update skill fresh-skill" }).click();

    await expect(feedbackOutput(page)).toContainText(
      "Fresh Skill (fresh-skill) was updated in the Plexus store, but syncing agents failed.",
    );
    await expect(feedbackOutput(page)).toContainText("codex: disk full");
    await expect(feedbackOutput(page)).toContainText("Previous version backed up.");
    expect(mock.posts).toEqual([{ id: "fresh-skill" }]);
    await expect(
      skillRow(page, "Fresh Skill").getByText("Up to date", { exact: true }),
    ).toBeVisible();
  });
});

async function seedMcpServers() {
  if (!harness) throw new Error("harness not started");
  await harness.seed([]);
  const allAgents = [...harness.core.ALL_AGENTS];
  await harness.core.writeMCP("personal", [
    {
      id: "context7",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
      description: "Documentation context",
      layer: "personal",
      enabledAgents: allAgents,
    },
    {
      id: "openai-docs",
      command: "npx",
      args: ["-y", "mcp-remote", "https://developers.openai.com/mcp"],
      description: "OpenAI developer docs",
      layer: "personal",
      enabledAgents: allAgents,
    },
  ]);
}

test.describe("MCP Servers (browser)", () => {
  test("keeps agent overrides collapsed by default and remembers custom config", async ({
    page,
  }) => {
    await seedMcpServers();
    await page.goto(`${harness!.baseUrl}/mcp`);

    await expect(page.getByRole("heading", { name: "MCP Servers", exact: true })).toBeVisible();
    const row = page.getByRole("row", { name: /context7/ });
    await expect(row).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Command", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Codex", exact: true })).toHaveCount(0);
    const toggle = page.getByRole("button", { name: /Agent overrides/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(
      row.getByRole("button", { name: "Delete context7 from Plexus and all agents" }),
    ).toBeVisible();
    await expect(row.locator('input[type="checkbox"]')).toHaveCount(0);

    await toggle.click();

    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Codex", exact: true })).toBeVisible();
    await expect(
      page.getByText("Per-agent overrides are advanced.", { exact: false }),
    ).toBeVisible();
    const claude = row.locator('input[type="checkbox"]').first();
    await expect(claude).toBeChecked();

    // Controlled checkbox updates only after the toggle API reloads the row.
    await claude.click();
    await expect(row.locator('input[type="checkbox"]').first()).not.toBeChecked();
    await expect(page.getByRole("button", { name: /Agent overrides \(1\)/ })).toBeVisible();

    await toggle.click();
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(row.getByText("Custom", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "MCP Servers", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Agent overrides \(1\)/ })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Claude", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("row", { name: /context7/ }).getByText("Custom", { exact: true }),
    ).toBeVisible();
  });

  test("removes an MCP server through the confirmation dialog", async ({ page }) => {
    await seedMcpServers();
    await page.goto(`${harness!.baseUrl}/mcp`);

    const row = page.getByRole("row", { name: /context7/ });
    await row.getByRole("button", { name: "Delete context7 from Plexus and all agents" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expect(page.getByRole("alertdialog")).toContainText("Remove MCP server?");
    await page.getByRole("button", { name: "Remove MCP", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("row", { name: /context7/ })).toHaveCount(0);
    await expect(page.getByRole("row", { name: /openai-docs/ })).toBeVisible();
  });
});
