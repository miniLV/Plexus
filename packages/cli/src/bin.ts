#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import kleur from "kleur";
import {
  ALL_AGENTS,
  type AgentId,
  detectAgents,
  ensureStoreScaffolding,
  joinTeam,
  pullTeam,
  runShareAll,
  teamStatus,
} from "plexus-agent-config-core";
import { runSkillsCommand } from "./skills.js";
import {
  type StartOptions,
  findWebDir,
  parseStartOptions,
  resolveDashboardCommand,
  startDashboard,
} from "./start.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function help(): void {
  console.log(`
${kleur.bold("Plexus")} – team-shared AI agent config

${kleur.bold("Usage:")}
  plexus              start the local dashboard (default)
  plexus start [port] [-p <port>] [--dev|--prod] [--host <host>]
  plexus detect       list detected AI agents on this machine
  plexus join <git-url>   subscribe to a team config repo
  plexus pull         refresh the team layer from upstream
  plexus sync [--prefer <agent>]  union Plexus + native config and apply to enabled agents
  plexus skills check [id] [--json]        check market-installed skills for updates
  plexus skills update <id> [--force]      update one skill and sync its enabled agents
  plexus skills update --all [--force]     update every eligible skill
  plexus status       show subscription / sync status
  plexus help         show this help
`);
}

async function cmdDetect(): Promise<void> {
  const agents = detectAgents();
  for (const a of agents) {
    const tag = a.installed ? kleur.green("installed") : kleur.gray("missing  ");
    console.log(`  ${tag}  ${a.displayName.padEnd(16)}  ${kleur.dim(a.rootDir)}`);
  }
}

const AGENTS = new Set<string>(ALL_AGENTS);

function preferredAgentFromArgs(args: string[]): AgentId | undefined {
  const idx = args.findIndex((arg) => arg === "--prefer" || arg === "--primary");
  if (idx < 0) return undefined;
  const value = args[idx + 1];
  if (!AGENTS.has(value ?? "")) {
    console.error(kleur.red(`Usage: plexus sync --prefer <${ALL_AGENTS.join("|")}>`));
    process.exit(1);
  }
  return value as AgentId;
}

async function cmdSync(args: string[]): Promise<void> {
  await ensureStoreScaffolding();
  const preferredAgent = preferredAgentFromArgs(args);
  console.log(kleur.cyan("→ sharing config across all enabled agents..."));
  const report = await runShareAll({ preferredAgent });
  if (report.preferredAgent && report.conflictsResolved > 0) {
    console.log(
      `  ${kleur.green("✓")} resolved ${report.conflictsResolved} conflict(s) with ${report.preferredAgent}`,
    );
  }
  console.log(
    `  ${kleur.green("✓")} imported ${report.imported.mcpWritten + report.imported.mcpExtended} MCP and ${
      report.imported.skillsWritten + report.imported.skillsExtended
    } skills`,
  );
  console.log(
    `  ${kleur.green("✓")} enabled ${report.shared.mcp} MCP and ${report.shared.skills} skills`,
  );
  if (report.rules.skipped) {
    console.log(`  ${kleur.yellow("warn")} ${report.rules.skipped}`);
  } else {
    console.log(
      `  ${kleur.green("✓")} applied rules to ${
        report.rules.applied.filter((r) => r.applied).length
      } agent files`,
    );
  }
  for (const r of report.results) {
    const ok = r.errors.length === 0;
    const head = ok ? kleur.green("✓") : kleur.red("✗");
    console.log(
      `  ${head} ${r.agent.padEnd(16)}  mcp=${r.applied.mcp}  skills=${r.applied.skills}`,
    );
    for (const w of r.warnings) console.log(`    ${kleur.yellow("warn")} ${w}`);
    for (const e of r.errors) console.log(`    ${kleur.red("err ")} ${e}`);
  }
}

async function cmdStatus(): Promise<void> {
  const ts = await teamStatus();
  if (ts.subscribed) {
    console.log(`Team:    ${kleur.cyan(ts.repoUrl ?? "")}`);
    if (ts.hasUpstreamUpdate) {
      console.log(
        `         ${kleur.yellow(`⟳ ${ts.behind} update(s) available – run 'plexus pull'`)}`,
      );
    } else {
      console.log(`         ${kleur.green("up-to-date")}`);
    }
  } else {
    console.log(`Team:    ${kleur.gray("not subscribed")}  (run 'plexus join <git-url>')`);
  }
  await cmdDetect();
}

async function cmdStart(options: StartOptions): Promise<void> {
  await ensureStoreScaffolding();
  const webDir = findWebDir({ dirname: __dirname, cwd: process.cwd() });
  if (!webDir) {
    console.error(
      kleur.red("Could not locate apps/web. If you cloned the monorepo, run from the repo root."),
    );
    process.exit(1);
  }

  const spec = resolveDashboardCommand(webDir, options.port, undefined, {
    mode: options.mode,
    host: options.host,
  });
  if (!spec) {
    console.error(
      kleur.red(
        `Could not resolve the Next.js CLI under ${webDir}. Run "npm install" there (or at the package root) and try again.`,
      ),
    );
    process.exit(1);
  }

  console.log(
    kleur.cyan(
      `→ Starting Plexus dashboard on http://${options.host ?? "localhost"}:${options.port}`,
    ),
  );
  console.log(kleur.dim(`  (mode: ${spec.args[1] === "start" ? "production" : "development"})`));

  startDashboard({
    ...spec,
    cwd: webDir,
    env: { ...process.env, PORT: String(options.port), PLEXUS_PORT: String(options.port) },
  });
}

async function main(): Promise<void> {
  const [, , cmd = "start", ...rest] = process.argv;
  switch (cmd) {
    case "help":
    case "--help":
    case "-h":
      help();
      return;
    case "detect":
      await cmdDetect();
      return;
    case "sync":
      await cmdSync(rest);
      return;
    case "skills": {
      const code = await runSkillsCommand(rest);
      if (code !== 0) process.exit(code);
      return;
    }
    case "status":
      await cmdStatus();
      return;
    case "join": {
      const url = rest[0];
      if (!url) {
        console.error(kleur.red("Usage: plexus join <git-url>"));
        process.exit(1);
      }
      const r = await joinTeam(url);
      console.log(r.ok ? kleur.green(r.message) : kleur.red(r.message));
      process.exit(r.ok ? 0 : 1);
      return;
    }
    case "pull": {
      const r = await pullTeam();
      console.log(r.ok ? kleur.green(r.message) : kleur.red(r.message));
      process.exit(r.ok ? 0 : 1);
      return;
    }
    case "start": {
      await cmdStart(parseStartOptions(rest));
      return;
    }
    default: {
      await cmdStart(parseStartOptions(rest));
      return;
    }
  }
}

main().catch((err) => {
  console.error(kleur.red("Fatal:"), err);
  process.exit(1);
});
