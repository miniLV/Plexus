# Plexus Agent Config

Local dashboard for syncing rules, MCP servers, and skills across Claude Code,
Cursor, Codex, Gemini CLI, Qwen Code, Factory Droid, DeepSeek Harness, OpenCode, and Pi.

## Quick start

Requires Node.js `^20.19.0` or `>=22.12.0`.

```bash
npx -y plexus-agent-config@latest start
```

Then open `http://localhost:7777`.

## One-click skill updates

Skills installed from the Skill Market can be updated in one place. Open
**Skills → Market updates** to see current and latest versions plus local edits,
then click **Update** or **Update all**. Agent switches are collapsed under
**Agent overrides** by default. Plexus snapshots the old version to Backups,
replaces the canonical copy in `~/.config/plexus/`, and syncs every installed,
enabled agent.

![Plexus Skills page with current and latest versions, Update and Update all](https://raw.githubusercontent.com/miniLV/Plexus/v0.0.22/docs/assets/readme/skill-updates-en.png)

Or from the CLI:

```bash
plexus skills check
plexus skills update --all
```

MCP servers use the same unified-by-default pattern: per-agent switches live under
**Agent overrides**, and MCP has no upstream version source so it has no Update
action. Local edits are protected unless you confirm them (or pass `--force`). See the
[Skill Updates section](https://github.com/miniLV/Plexus/blob/master/README.en.md#one-click-skill-updates) for the
full flow. The Tauri desktop app (macOS menu bar / Windows and Linux tray) opens
the same dashboard and store; installers are on the
[latest GitHub release](https://github.com/miniLV/Plexus/releases/latest).

## What it does

- imports existing agent config from your machine
- keeps a canonical local store under `~/.config/plexus/`
- syncs rules, MCP servers, and skills back into each tool's native format
- checks market-installed skills for updates and updates them in one click
- snapshots native files before writes
- partial-writes shared config files instead of replacing them wholesale

Plexus does not execute MCP servers.

## Supported agents

- Claude Code
- Cursor
- Codex
- Gemini CLI
- Qwen Code
- Factory Droid
- DeepSeek Harness
- OpenCode
- Pi

## Links

- Homepage: https://minilv.github.io/Plexus/
- Repository: https://github.com/miniLV/Plexus
- Guides: https://minilv.github.io/Plexus/guides.html
