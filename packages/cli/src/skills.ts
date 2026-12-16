import kleur from "kleur";
import {
  type ApplySkillUpdateResult,
  type ApplySkillUpdatesResult,
  type SkillUpdateCheck,
  type SkillUpdateCheckReport,
  applySkillUpdate,
  applySkillUpdates,
  checkSkillUpdate,
  checkSkillUpdates,
} from "plexus-agent-config-core";

export interface SkillsCommandIO {
  log: (line: string) => void;
  error: (line: string) => void;
}

export interface SkillsCommandOptions {
  action: "check" | "update";
  id?: string;
  all: boolean;
  force: boolean;
  json: boolean;
}

export type SkillsCommandParseResult =
  | { ok: true; options: SkillsCommandOptions }
  | { ok: false; error: string };

export const SKILLS_USAGE = [
  "Usage:",
  "  plexus skills check [id] [--json]        check market-installed skills for updates",
  "  plexus skills update <id> [--force]      update one skill and sync its enabled agents",
  "  plexus skills update --all [--force]     update every eligible skill",
].join("\n");

export function parseSkillsArgs(args: string[]): SkillsCommandParseResult {
  const [action, ...rest] = args;
  if (action !== "check" && action !== "update") {
    return {
      ok: false,
      error: action ? `Unknown skills command "${action}".\n${SKILLS_USAGE}` : SKILLS_USAGE,
    };
  }

  let id: string | undefined;
  let all = false;
  let force = false;
  let json = false;

  for (const token of rest) {
    if (token === "--all") {
      all = true;
    } else if (token === "--force") {
      force = true;
    } else if (token === "--json") {
      json = true;
    } else if (token.startsWith("-")) {
      return { ok: false, error: `Unknown option "${token}".\n${SKILLS_USAGE}` };
    } else if (id !== undefined) {
      return { ok: false, error: `Unexpected argument "${token}".\n${SKILLS_USAGE}` };
    } else {
      id = token;
    }
  }

  if (action === "check") {
    if (all) {
      return {
        ok: false,
        error: `--all is only valid for "plexus skills update".\n${SKILLS_USAGE}`,
      };
    }
    if (force) {
      return {
        ok: false,
        error: `--force is only valid for "plexus skills update".\n${SKILLS_USAGE}`,
      };
    }
    return {
      ok: true,
      options: { action, ...(id ? { id } : {}), all: false, force: false, json },
    };
  }

  if (all && id !== undefined) {
    return { ok: false, error: `Pass either a skill id or --all, not both.\n${SKILLS_USAGE}` };
  }
  if (!all && id === undefined) {
    return { ok: false, error: `Missing skill id.\n${SKILLS_USAGE}` };
  }
  return { ok: true, options: { action, ...(id ? { id } : {}), all, force, json } };
}

function shortCommit(commit?: string): string {
  return commit ? commit.slice(0, 7) : "unknown";
}

function checkSymbol(check: SkillUpdateCheck): string {
  switch (check.status) {
    case "up-to-date":
      return kleur.green("✓");
    case "update-available":
      return kleur.cyan("↑");
    case "modified":
      return kleur.yellow("!");
    case "no-source":
      return kleur.gray("·");
    case "error":
      return kleur.red("✗");
  }
}

function describeCheck(check: SkillUpdateCheck): string {
  switch (check.status) {
    case "up-to-date":
      return kleur.green("up to date");
    case "update-available":
      return kleur.cyan(
        `update available (${shortCommit(check.installedCommit)} → ${shortCommit(check.upstreamCommit)})`,
      );
    case "modified": {
      const upstream = check.updateAvailable ? " (upstream update available)" : "";
      return kleur.yellow(`locally modified${upstream}`);
    }
    case "no-source":
      return kleur.gray("untracked (no tracked source)");
    case "error":
      return kleur.red(`error: ${check.error ?? "update check failed"}`);
  }
}

function printCheck(io: SkillsCommandIO, check: SkillUpdateCheck): void {
  io.log(`  ${checkSymbol(check)} ${check.id.padEnd(24)} ${describeCheck(check)}`);
}

function printCheckReport(io: SkillsCommandIO, report: SkillUpdateCheckReport): void {
  if (report.skills.length === 0) {
    io.log("No skills in the personal Plexus store.");
    return;
  }
  io.log(kleur.bold("Skill updates:"));
  for (const check of report.skills) printCheck(io, check);
}

function printAgentResults(io: SkillsCommandIO, result: ApplySkillUpdateResult): void {
  for (const agentResult of result.results ?? []) {
    const mark = agentResult.errors.length === 0 ? kleur.green("✓") : kleur.red("✗");
    io.log(
      `    ${mark} ${agentResult.agent.padEnd(16)} mcp=${agentResult.applied.mcp} skills=${agentResult.applied.skills}`,
    );
    for (const warning of agentResult.warnings) {
      io.log(`      ${kleur.yellow("warn")} ${warning}`);
    }
    for (const error of agentResult.errors) {
      io.log(`      ${kleur.red("err ")} ${error}`);
    }
  }
}

function printUpdateResult(io: SkillsCommandIO, result: ApplySkillUpdateResult): void {
  if (result.ok && result.updated) {
    io.log(`  ${kleur.green("✓")} Updated ${result.id} (${shortCommit(result.commit)})`);
    if (result.backup) io.log(`    backup: ${result.backup}`);
    printAgentResults(io, result);
    return;
  }
  if (result.ok) {
    io.log(`  ${kleur.green("✓")} ${result.id} is already up to date`);
    return;
  }
  io.log(`  ${kleur.red("✗")} ${result.id}: ${result.error ?? "update failed"}`);
  // A post-write sync failure still replaced the canonical bundle; report the
  // backup and per-agent outcome so the caller can see what changed and retry.
  if (result.updated) {
    if (result.backup) io.log(`    backup: ${result.backup}`);
    printAgentResults(io, result);
  }
  if (result.code === "local-modified") {
    io.log(`    ${kleur.yellow("hint")} Re-run with --force to overwrite local changes.`);
  }
}

function printUpdateAll(io: SkillsCommandIO, result: ApplySkillUpdatesResult): void {
  for (const entry of result.results) {
    if (entry.ok && entry.updated) {
      io.log(`  ${kleur.green("✓")} Updated ${entry.id} (${shortCommit(entry.commit)})`);
    } else if (entry.ok) {
      io.log(`  ${kleur.green("✓")} ${entry.id} is already up to date`);
    } else {
      io.log(`  ${kleur.red("✗")} ${entry.id}: ${entry.error ?? "update failed"}`);
      if (entry.updated) {
        if (entry.backup) io.log(`    backup: ${entry.backup}`);
        printAgentResults(io, entry);
      }
      if (entry.code === "local-modified") {
        io.log(`    ${kleur.yellow("hint")} Re-run with --force to overwrite local changes.`);
      }
    }
  }
  for (const skip of result.skipped) {
    const detail =
      skip.reason === "no-source"
        ? "no tracked source"
        : "locally modified; use --force to overwrite";
    io.log(`  ${kleur.gray("·")} ${skip.id} skipped (${detail})`);
  }
  io.log(
    kleur.dim(
      `Summary: ${result.updated} updated, ${result.unchanged} unchanged, ${result.failed} failed, ${result.skipped.length} skipped.`,
    ),
  );
}

/**
 * Run `plexus skills ...` and return the process exit code.
 *
 * `check` exits non-zero only when a check failed; `update` exits non-zero when
 * the update was refused or failed.
 */
export async function runSkillsCommand(
  args: string[],
  io: SkillsCommandIO = console,
): Promise<number> {
  const parsed = parseSkillsArgs(args);
  if (!parsed.ok) {
    io.error(kleur.red(parsed.error));
    return 1;
  }
  const options = parsed.options;

  try {
    if (options.action === "check") {
      if (options.id) {
        const check = await checkSkillUpdate(options.id);
        if (options.json) io.log(JSON.stringify(check, null, 2));
        else printCheck(io, check);
        return check.status === "error" ? 1 : 0;
      }
      const report = await checkSkillUpdates();
      if (options.json) io.log(JSON.stringify(report, null, 2));
      else printCheckReport(io, report);
      return report.skills.some((check) => check.status === "error") ? 1 : 0;
    }

    if (options.all) {
      const result = await applySkillUpdates({ force: options.force });
      if (options.json) io.log(JSON.stringify(result, null, 2));
      else printUpdateAll(io, result);
      return result.ok ? 0 : 1;
    }

    const result = await applySkillUpdate({ id: options.id ?? "", force: options.force });
    if (options.json) io.log(JSON.stringify(result, null, 2));
    else printUpdateResult(io, result);
    return result.ok ? 0 : 1;
  } catch (err) {
    io.error(kleur.red(`Skill update failed: ${(err as Error).message}`));
    return 1;
  }
}
