<h1 align="center">Plexus</h1>

<p align="center">
  <strong>One local home for Rules, MCP servers, and Skills — synced to every AI coding agent.</strong>
</p>

<p align="center">
  Local dashboard + macOS menu bar / Windows and Linux tray app.<br />
  Works with Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, Factory Droid, DeepSeek Harness, OpenCode, and Pi.
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/releases/latest">Latest Release</a> ·
  <a href="https://minilv.github.io/Plexus/">Homepage</a> ·
  <a href="https://minilv.github.io/Plexus/guides.html">Guides</a> ·
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <code>npx -y plexus-agent-config@latest start</code>
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/actions/workflows/ci.yml">
    <img alt="CI" src="https://github.com/miniLV/Plexus/actions/workflows/ci.yml/badge.svg" />
  </a>
  <a href="https://github.com/miniLV/Plexus/releases">
    <img alt="Release" src="https://img.shields.io/github/v/release/miniLV/Plexus?include_prereleases" />
  </a>
  <a href="https://www.npmjs.com/package/plexus-agent-config">
    <img alt="npm" src="https://img.shields.io/npm/v/plexus-agent-config" />
  </a>
  <a href="./LICENSE">
    <img alt="License" src="https://img.shields.io/github/license/miniLV/Plexus" />
  </a>
  <img alt="Local first" src="https://img.shields.io/badge/local--first-yes-2ea043" />
</p>

<p align="center">
  <img src="docs/assets/readme/dashboard-en.png" alt="Plexus dashboard" width="860" />
</p>

## One-click skill updates

Skills installed from the Skill Market record their source. Open **Skills → Market updates** to see current/latest versions and local edits, then click **Update all**: Plexus snapshots the old version, replaces the copy in the Plexus store, and syncs it to every installed, enabled agent. The table shows current and latest versions; per-agent switches are collapsed under **Agent overrides** by default.

<p align="center">
  <img src="docs/assets/readme/skill-updates-en.png" alt="Plexus Skills page with current/latest versions, Update and Update all" width="860" />
</p>

1. Open **Skills**. The desktop app's menu-bar / tray **Skills** entry opens the same page.
2. Review **Market updates**: **Update available** skills can be updated directly; **Local modified** skills ask for confirmation first.
3. Click **Update all**. Previous versions land in **Backups** and can be restored.

<p align="center">
  <img src="docs/assets/readme/skill-updates-result-en.png" alt="Plexus Skills page after Update all" width="860" />
</p>

| Status | Meaning |
| --- | --- |
| **Update available** | Upstream has a newer version; update directly |
| **Local modified** | Local edits exist; confirm first or use CLI `--force` |
| **Up to date** | Already current |
| **Untracked** | Team / native-only / manual skills; team skills use `plexus pull && plexus sync` |
| **Check failed** | Upstream could not be checked; reports the error without writing |

- Local edits are protected by default; `Update all` only forces the skills listed in the confirmation dialog, while the CLI uses `--force`.
- Updates cover single-skill repos installed from the Market, with no background scheduler; `plexus skills check` scans the personal store only.

```bash
plexus skills check
plexus skills update <id>
plexus skills update --all
plexus skills update --all --force
```

## What Plexus Does

Plexus uses `~/.config/plexus/` as its canonical store: `team/` comes from a shared Git repo, and `personal/` overrides entries with the same ID. Rules, MCP servers, and skills project to each tool's native paths; native files are snapshotted before writes, and shared MCP files are partial-written.

| Capability | What it does |
| --- | --- |
| Rules | One baseline synced to native instruction files such as `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md` |
| MCP Servers | Sync team / personal MCP into each agent's native format |
| Skills | Install from Skill Market and link or copy to every enabled agent |
| Skill Updates | Show current/latest versions, check upstream changes and local edits, update in one click, snapshot then sync |
| Team Layer | Subscribe to a Git repo for shared rules, MCP, and skills |
| Mirror | Preview and copy effective config from one agent to others |
| Backups | Auto-snapshot before writes; restore from the dashboard |
| Desktop App | macOS menu bar / Windows and Linux tray, reusing the same dashboard and store |

Plexus does not execute MCP servers or host models.

## Quick Start

Requires Node.js `^20.19.0 || >=22.12.0`. Run the command at the top, or install with `npm install -g plexus-agent-config` and run `plexus`; then open <http://localhost:7777>.

On first use, click **Share config everywhere**: Plexus detects installed agents, merges existing config, and shows a preview before snapshotting and writing. The desktop app needs no Node; installers are on the [Latest Release](https://github.com/miniLV/Plexus/releases/latest) page.

## Supported Agents

| Agent | Rules target | MCP target | Skills target | MCP write mode |
| --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` | `~/.claude.json` | `~/.claude/skills/` | partial write |
| Cursor | `~/.cursor/AGENTS.md` | `~/.cursor/mcp.json` | `~/.cursor/skills/` | symlink or copy |
| Codex | `~/.codex/AGENTS.md` | `~/.codex/config.toml` | `~/.codex/skills/` | partial write |
| Gemini CLI | `~/.gemini/GEMINI.md` | `~/.gemini/settings.json` | `~/.gemini/skills/` | partial write |
| Qwen Code | `~/.qwen/QWEN.md` | `~/.qwen/settings.json` | `~/.qwen/skills/` | partial write |
| Factory Droid | `~/.factory/AGENTS.md` | `~/.factory/mcp.json` | `~/.factory/skills/` | symlink or copy |
| DeepSeek Harness | `~/.dsh/AGENTS.md` | `~/.dsh/mcp.json` | `~/.dsh/skills/` | partial write |
| OpenCode | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/opencode.json` | `~/.config/opencode/skills/` | partial write |
| Pi | `~/.pi/agent/AGENTS.md` | `~/.pi/agent/mcp.json` | `~/.pi/agent/skills/` | partial write |

Partial write changes only the MCP section and preserves the auth, history, profile, and settings data owned by the agent in the same file. Dedicated MCP files use symlink or copy mode, with the previous file quarantined first.

Settings → Agent Catalog also lists manual presets for Windsurf, Kiro, VS Code Copilot, Cline, Roo Code, Continue, and others. Tools without a native adapter can register a custom instruction file as a custom agent for viewing, editing, and backups.

## MCP Servers

MCP servers use one shared config across all installed agents by default. Open **Agent overrides** only when you need per-agent switches; non-unified rows keep a **Custom** marker. MCP has no upstream version source, so there is no Update action here — only add, delete, and per-agent toggles.

<p align="center">
  <img src="docs/assets/readme/mcp-en.png" alt="Plexus MCP Servers" width="860" />
</p>

## Skill Market

**Skill Market** browses, searches, and paginates community skills ranked by GitHub stars. Install one into the personal store with a click; Plexus records the source and syncs it to every enabled agent. Only single-skill repos are accepted: `SKILL.md` must have valid frontmatter with a non-empty `name`, and resource paths must stay inside the repo.

<p align="center">
  <img src="docs/assets/readme/market-en.png" alt="Plexus Skill Market" width="860" />
</p>

Market browsing and update checks use the GitHub API; set `GITHUB_TOKEN` / `GH_TOKEN` to raise the rate limit.

## Desktop App

The Tauri 2 shell uses the system WebView and starts or reuses the same local dashboard server; the UI matches the browser dashboard, and the canonical store remains `~/.config/plexus/`. It bundles Node 20 and the Next.js standalone dashboard, so no system Node is required; macOS needs 12+, Windows needs WebView2, and Linux needs WebKitGTK. The macOS menu bar / Windows and Linux tray offers Open Plexus, Skills, Skill Market, Rules, MCP Servers, and Quit; on macOS it also offers **Check for Updates…**, which uses Sparkle to download and install an update on demand (no background checks). Closing the window hides it to the tray, and the app is single-instance.

| Platform | Artifact |
| --- | --- |
| macOS | arm64 / x64 `.dmg` + `.zip`, plus `appcast-<arch>.xml` update feeds |
| Windows | x64 `setup.exe` |
| Linux | x64 `.AppImage` + `.deb` |

The desktop app is not published to npm; download installers from the [Latest Release](https://github.com/miniLV/Plexus/releases/latest). Releases include desktop artifacts as of v0.0.20; the desktop app has used Tauri since v0.0.23, cutting the macOS arm64 zip from 144.4 MB (v0.0.22) to 39.8 MB. macOS update feeds and EdDSA update signatures are produced from the repository's `SPARKLE_PRIVATE_KEY`. Apple Tauri signing credentials are not configured in this repository, so macOS builds are ad-hoc and Windows builds are unsigned and may trigger Gatekeeper / SmartScreen warnings. Build, prerequisites, Sparkle key setup, Apple signing env vars, per-platform sizes, and the manual smoke checklist are in [docs/desktop-release.md](./docs/desktop-release.md).

## CLI

```text
plexus                       start the dashboard
plexus start [port] [-p <port>] [--dev|--prod] [--host <host>]
plexus detect                list detected agents
plexus join <url>            clone a team config repo into ~/.config/plexus/team
plexus pull                  pull the configured team repo
plexus sync                  union Plexus + native config and apply to enabled agents
plexus sync --prefer codex   use Codex only to resolve native-native conflicts
plexus skills check [id] [--json]        check market-installed skills for updates
plexus skills update <id> [--force]      update one skill and sync its enabled agents
plexus skills update --all [--force]     update every eligible skill
plexus status                show team subscription and sync status
plexus help
```

## Safety Model

- Plexus is local-first, does not execute MCP servers, and sends no telemetry.
- Native agent files are snapshotted before writes and can be restored from **Backups**.
- Shared MCP files use partial writes; dedicated MCP files use symlink or copy, with the previous file quarantined first.
- Skill updates protect local edits and snapshot before replacing and syncing; they never run the share-all import path or merge agent-native config.
- Debug returns metadata only; imported MCP `env` values are plaintext in the local personal store, so do not push an unredacted personal layer to a team repo.

## Development

```bash
npm ci
npm run dev          # dashboard on :7777
npm run verify       # Biome + unit tests + builds (does not compile Tauri)
npm run test:e2e     # requires npm run build and Playwright Chromium

# Desktop (Tauri): dev, packaging, Rust tests
npm run dev:desktop
npm run dist:desktop
npm run test:desktop:rust

# macOS packaging needs Sparkle update signing
# export SPARKLE_PRIVATE_KEY="$(cat sparkle_private_key.txt)"
# npm run dist:desktop -- --mac --arm64 --dir
```

Desktop packaging, prerequisites, signing, and the manual smoke checklist are covered in [docs/desktop-release.md](./docs/desktop-release.md); repository layout and development conventions are in [CLAUDE.md](./CLAUDE.md).

## Current Scope

Plexus is still evolving; current boundaries:

- Skill updates cover single-skill repos installed from the Skill Market into the personal store; team / native-only / manual skills are excluded, multi-skill repos are unsupported, and there is no background scheduler.
- Only user-level config is managed; project-level skills and MCP are not supported.
- The desktop app uses Tauri 2 + the system WebView and reuses the dashboard/store: macOS has manual Sparkle update checks (**Check for Updates…**), with background auto-checks and auto-install disabled; Windows update support is TBD (WinSparkle vs the official Tauri updater). There is no separate compact menu bar panel or launch-at-login, and without Apple Tauri signing credentials builds remain ad-hoc / unsigned.
- Windows is best-effort; CI covers Windows verify and E2E, but the four desktop installers have not been manually launch-smoke-tested on each platform. Team PR proposals and full custom-agent adapters remain future work.

## License

[Apache-2.0](./LICENSE)
