<h1 align="center">Plexus</h1>

<p align="center">
  <strong>Plexus Agent Config - one local dashboard for sharing rules, MCP servers, and skills across Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, and OpenCode.</strong>
</p>

<p align="center">
  Import what you already have in Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, OpenCode, and then share it with the other agents on your machine.
</p>

<p align="center">
  <a href="https://github.com/miniLV/Plexus/releases/latest">Latest Release</a> ·
  <a href="https://minilv.github.io/Plexus/">Homepage</a> ·
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <code>npx -y plexus-agent-config@latest start</code>
</p>

<p align="center">
  Use-case guides:
  <a href="https://minilv.github.io/Plexus/guides.html">Guides</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-sync-claude-code-and-cursor-configs.html">Claude Code / Cursor Config</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-sync-claude-code-and-codex-skills-mcp.html">Claude Code / Codex Skills + MCP</a> ·
  <a href="https://minilv.github.io/Plexus/how-to-keep-claude-md-and-agents-md-in-sync.html">CLAUDE.md / AGENTS.md</a>
</p>

<p align="center">
  Best fit for developers already using Claude Code plus Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, or OpenCode and feeling config drift.
</p>

<p align="center">
  local-first · snapshots before native writes · partial-writes shared config files instead of replacing them
</p>

<p align="center">
  If Plexus saves you from maintaining the same agent config in five places, a GitHub star helps other multi-agent developers find it.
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

## New: one-click skill updates for every agent

Skills installed from the Skill Market can now be updated in one place. Open **Skills → Market updates**, review upstream updates and local edits, and click **Update all**. Plexus snapshots the old version under **Backups**, replaces the canonical copy in `~/.config/plexus/`, and syncs every installed, enabled agent — Claude Code, Cursor, Codex, Gemini CLI, Qwen Code, Factory Droid, DeepSeek Harness, and OpenCode. No more editing each tool's directory one by one.

<p align="center">
  <img src="docs/assets/readme/skill-updates-en.png" alt="Plexus Skills page with Market updates and Update all" width="860" />
</p>

The screenshot shows 5 installed agents; every installed, enabled agent is synced after an update.

### How it works

1. Open **Skills** in the dashboard. The desktop app's menu-bar / tray **Skills** entry opens the same page.
2. Check the **Market updates** panel. **Update available** skills can be updated directly; **Local modified** skills require a confirmation that names the skill and says whether upstream also moved.
3. Click **Update all**. If local edits would be overwritten, Plexus lists the affected skills and asks for confirmation first; after you confirm, every eligible skill is updated.
4. The update is written to the Plexus canonical store and synced to every installed, enabled agent. Previous versions and affected native files are saved in **Backups** and remain restorable.

After **Update all**, the status changes to **Up to date** and the result appears in the panel:

<p align="center">
  <img src="docs/assets/readme/skill-updates-result-en.png" alt="Plexus Skills page after clicking Update all" width="860" />
</p>

You can also check and update from the CLI:

```bash
npx -y plexus-agent-config@latest skills check
npx -y plexus-agent-config@latest skills update --all
```

Local-edit protection, `--force` boundaries, backups and safety guarantees, and untracked skills are covered under [Skill Updates](#skill-updates). Desktop installers are on the [Latest Release](https://github.com/miniLV/Plexus/releases/latest) page.

---

## Why Plexus?

Modern AI coding work is multi-agent. One person might use Claude Code for
planning, Cursor for editing, Codex for automation, then jump into Gemini CLI,
Qwen Code, DeepSeek Harness, OpenCode, Windsurf, or Kiro for specific workflows. Each tool has its own
config files, MCP format, skills folder, and instruction file.

That means every useful update turns into busywork:

- paste the same MCP server into multiple native config files
- keep `CLAUDE.md` and `AGENTS.md` in sync
- duplicate skills or prompts across agent-specific folders
- remember what changed when an agent breaks
- undo a bad sync without losing unrelated auth or history

Plexus gives those tools one local source of truth.

## 30-Second Pitch

Use Plexus if you run Claude Code plus Cursor, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, or OpenCode and are tired of hand-editing the same config in five places.

Plexus treats `~/.config/plexus/` as the local canonical store, scans each agent's native config, and merges the Plexus store plus native-only entries as a union. You only choose a version when the same ID has different content; normal sync no longer asks you to choose a source. Native files are snapshotted before writes, so you can undo from the Backups page. Plexus also includes a desktop app (macOS menu bar / Windows and Linux system tray) that opens the same local server and store; see Desktop App below for builds and artifacts.

## What It Does

| Capability | What Plexus manages |
| --- | --- |
| Global Rules | One baseline in `~/.config/plexus/personal/rules/global.md`, projected to `CLAUDE.md` and `AGENTS.md` |
| MCP Servers | Team + personal MCP servers synced into each agent's native format |
| Skills | Markdown skill bundles linked or copied into each agent's skill directory |
| Skill Market | Browse community skills ranked by GitHub stars, install them with one click, and record their source for later updates |
| Skill Updates | Check Skill Market installs for upstream updates and local edits; one-click update, protect local edits, back up, and sync to every enabled agent |
| Mirror | Copy effective config from one agent to other agents with a preview |
| Backups | Snapshot native files before writes, then restore from the dashboard |
| Team Layer | Subscribe to a Git repo for team-approved MCPs and skills |
| Desktop App | Electron shell with a macOS menu bar / Windows and Linux tray entry point that reuses the same dashboard and `~/.config/plexus/` store |

Plexus does not run your MCP servers. It is a local dashboard (and a desktop
app built on the same server) for safely editing and projecting configuration.

## The Sync Model In One Image

Plexus does not force every AI tool into one invented format. It keeps one
canonical config on the local machine, then chooses the safest projection
mechanism for each file type: symlinks for Rules and Skills, cache symlinks for
exclusive MCP files, and partial writes for shared native config files.

<p align="center">
  <img src="docs/assets/readme/config-sharing-map-en.png" alt="Plexus config sharing architecture map" width="860" />
</p>

You can open the same map from the local dashboard at
`/architecture/config-sharing-map.html`.

The manual entry point for new tools is **Settings -> Agent Catalog**. If an AI
agent is not built in yet, click **Add agent** to register its instruction file;
Plexus can view, edit, and back it up now, while MCP / Skills adapters can be
added later.

## Quick Start

Requires Node.js `^20.19.0 || >=22.12.0` (`.nvmrc` pins `20.19.6`).

Plexus ships as one npm package. The internal core and web dashboard are included, so users do not need to install multiple packages.

```bash
npm install -g plexus-agent-config
plexus
```

Open [http://localhost:7777](http://localhost:7777).

Or run it without a global install:

```bash
npx -y plexus-agent-config@latest start
```

You can also check which agents Plexus detects first:

```bash
plexus detect
```

Want a menu bar or system tray entry point? The desktop app reuses the same dashboard and `~/.config/plexus/` store; platform artifacts, install steps, and current limits are covered in Desktop App below.

### Run from source

```bash
git clone https://github.com/miniLV/Plexus.git
cd Plexus
npm ci
npm run dev
```

Open [http://localhost:7777](http://localhost:7777).

On first run, click **Share config everywhere** in the dashboard:

1. Plexus detects installed agents and merges the Plexus store, native Rules, MCP servers, and Skills as a union.
2. It shows a smart-merge preview; only same-ID content conflicts need a version choice.
3. It applies config to enabled agents and snapshots native files before writing.

For a linked local CLI:

```bash
npm run link
plexus
```

To remove the linked CLI:

```bash
npm run unlink
```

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

Partial write means Plexus rewrites only the MCP section and preserves the
agent-owned auth, history, profile, and settings data in the same file.

Settings also includes an Agent Catalog for common tools such as Windsurf,
Kiro, VS Code Copilot, Cline, Roo Code, Kilo Code, Continue, Aider, Amp,
OpenHands, and Zed AI. Tools without a native Plexus adapter are shown as
manual presets so users can register a custom instruction file quickly.

The manual entry point is **Settings -> Agent Catalog -> Add agent**. Use it when a new tool is not in the built-in list yet, or when your local path differs from the preset.

## How It Works

Plexus stores canonical config under `~/.config/plexus/`:

```text
~/.config/plexus/
├── config.yaml
├── team/
├── personal/
│   ├── mcp/servers.yaml
│   ├── rules/global.md
│   └── skills/<id>/
│       ├── SKILL.md
│       └── .plexus.json    # enabledAgents + market source metadata
├── desktop/                # Electron profile for the desktop app
├── .cache/mcp/
└── backups/
```

The `team/` layer is intended to come from a shared Git repo. The `personal/`
layer belongs to the local user and overrides team entries with the same ID.

Skills installed from the Skill Market record their GitHub source in `.plexus.json` (repo, ref, commit, `SKILL.md` path, and bundle fingerprint) while `SKILL.md` keeps its agent-native frontmatter. The desktop app's Chromium profile also lives under the same Plexus root (`desktop/`), and it does not create a second config store.

For single-purpose native MCP files such as Cursor and Factory Droid, Plexus
uses symlinks when possible. For shared native files such as `~/.claude.json`,
`~/.codex/config.toml`, `~/.gemini/settings.json`, `~/.qwen/settings.json`,
`~/.dsh/mcp.json`, and `~/.config/opencode/opencode.json`,
Plexus partial-writes only the MCP section.

## Team Starter Repo

You can use [miniLV/agent-primer](https://github.com/miniLV/agent-primer) as a first team baseline. It includes:

- `rules/global.md`: shared agent behavior rules
- `skills/<id>/SKILL.md`: reusable team skills
- `mcp/servers.yaml`: team-approved MCP servers

```bash
plexus join https://github.com/miniLV/agent-primer.git
plexus pull
plexus sync
```

You can also do this from the dashboard: open **Team**, click **Use
agent-primer**, then click **Join**. If the repo is private, make sure your
local GitHub credential can access it, or use the SSH URL:
`git@github.com:miniLV/agent-primer.git`.

This clones `agent-primer` into `~/.config/plexus/team/`. Plexus then treats it
as the team layer and overlays your local `~/.config/plexus/personal/` layer:

```text
agent-primer repo
  rules/global.md        -> Plexus Team Rules
  skills/*/SKILL.md      -> Plexus Team Skills
  mcp/servers.yaml       -> Plexus Team MCP

local machine
  ~/.config/plexus/team/     # git clone of agent-primer
  ~/.config/plexus/personal/ # your overrides, secrets, local paths
```

Example: your team adds the `code-review` skill to `agent-primer`. Every member
runs `plexus pull && plexus sync`, and that skill is projected into Claude Code,
Cursor, Codex, and other enabled agents. The team can keep the `github` MCP as
an optional placeholder; each person enables it from the Plexus MCP page and
adds their own token in the personal layer.

Note: MCP servers that depend on personal tokens, local paths, or database
connection strings should stay as placeholders / optional entries in the team
repo, then be completed or overridden from the user's local
`~/.config/plexus/personal/` layer.

## Skill Market

Open **Skill Market** to browse community agent skills from GitHub, ranked
by stars, with free-text search and pagination (up to 5 pages). Click
**Install** on a skill and Plexus will:

1. Download the repo tarball and extract it to a temp directory.
2. Locate `SKILL.md` (preferring the repo root) and read its frontmatter.
3. Write `SKILL.md` plus sibling resources (`scripts/`, `references/`, `assets/`,
   …) into `~/.config/plexus/personal/skills/<repo>/`, and record source
   metadata (repo, ref, commit, `SKILL.md` path, bundle fingerprint) in
   `.plexus.json`.
4. Snapshot native files, then sync to all enabled agents.

One install works across every supported agent — Claude Code, Cursor, Codex,
Gemini CLI, Qwen Code, Factory Droid, DeepSeek Harness, and OpenCode.

<p align="center">
  <img src="docs/assets/readme/market-en.png" alt="Plexus skill market" width="860" />
</p>

Already-installed skills show **Installed**. Repos that are not single-skill
(no `SKILL.md`, multiple skills, or a `SKILL.md` without usable YAML frontmatter
and a non-empty `name`) are rejected with a clear message rather than writing
broken config. Install also rejects bundles whose selected `SKILL.md` or sibling
resources resolve outside the downloaded repository through symlinks.

After install, check upstream updates from the **Market updates** panel on the dashboard's **Skills** page, or with `plexus skills check` / `plexus skills update`; see Skill Updates below for the full flow.

Market browsing and update checks both use the GitHub API. They are rate-limited
without a token; set `GITHUB_TOKEN` / `GH_TOKEN` (or keep `gh` signed in) to
raise the limit automatically.

## Skill Updates

Skills installed from the **Skill Market** record their GitHub source, so Plexus can check whether upstream has a new commit and whether your copy under `~/.config/plexus/personal/skills/<id>/` has been edited. Only personal-store skills with recorded source can be updated:

- **Tracked**: single-skill repos installed from the Skill Market with recorded source metadata.
- **Untracked**: team-layer skills, skills that exist only in an agent's native directory, and manually created or imported personal skills without source metadata. They appear as **Untracked** on the **Skills** page with the reason, and offer no update action.
  - Team skills are managed by the team repo: run `plexus pull` and then sync (`plexus sync`).
  - Native-only and manual skills have no market source; normal sync still handles store ↔ native projection.
  - `plexus skills check` scans the personal store only, so team and native-only rows do not appear in CLI output.

Checks compare the installed commit with the commit currently resolved for the recorded ref (or the repo default branch when no ref was recorded), and compare the current bundle with the bundle fingerprint recorded at install time. If an install could not record a commit (for example a transient GitHub API failure), the check downloads and validates that upstream revision and compares its staged bundle fingerprint instead of assuming an update exists; an unchanged clean skill is reported as **Up to date**, and a different upstream bundle is reported as **Update available**. Statuses are **Update available**, **Local modified** (local files differ from the recorded fingerprint, even if upstream did not change), **Up to date**, **Untracked**, and **Check failed** (deleted or renamed repo, missing ref, GitHub rate limit, invalid recorded source path, etc.; a failed check reports the error and writes nothing).

### Local-edit protection and force updates

Plexus never silently overwrites edits in your personal store:

- Locally modified skills (when the check succeeds): `plexus skills update <id>` refuses and suggests `--force`; `plexus skills update --all` skips them unless `--force` is passed explicitly. In the dashboard these rows show **Local modified** and require clicking **Update…** (when upstream also moved) or **Reset…** (when upstream did not move) and confirming; the single-skill confirmation names the skill and says whether upstream also changed. If **Update all** could overwrite local edits, it asks for confirmation first and lists every affected skill.
- With `--force` / after confirming in the dashboard, local edits are replaced by the upstream version. Even when upstream has no new commit, forcing a locally modified skill resets it to the current upstream copy. In the browser path, **Update all** only force-overwrites the specific locally modified skills named in its confirmation dialog; a skill that looked clean at check time but was edited afterwards is still skipped as locally modified. The CLI keeps `plexus skills update --all --force` as an explicit escape hatch.
- A skill with an upstream update and no local edits can be updated directly.

### What an update does

An update:

1. Resolves the recorded repo / ref and downloads that commit.
2. Reads only the recorded `source.path` (it does not rediscover the repo layout) and validates the `SKILL.md` frontmatter.
3. Replaces the whole canonical bundle (removing files deleted upstream), preserves `enabledAgents`, and updates `commit`, `fingerprint`, and `installedAt` in `.plexus.json`.
4. Snapshots the previous canonical bundle and native agent files under `~/.config/plexus/backups/` before replacing anything.
5. Fans out through the normal store → agents sync to installed, enabled agents. Updates never use the share-all import path and never import or merge agent-native config.

Download, validation, staging, or backup failures leave the store and native agent files untouched. If the store was replaced but a later agent sync fails, the result is reported as `sync-failed` with the backup path (and per-agent results when available) so you can retry or restore.

### Where to run it

In the dashboard, the **Market updates** panel on the **Skills** page checks on load and when you click **Refresh status**, and shows status badges, commit hints, per-row update actions, and **Update all**. The existing add, delete, toggle, and Sync actions are unchanged.

CLI:

```bash
plexus skills check                  # check every skill in the personal store
plexus skills check code-review      # check one skill
plexus skills check --json           # print the raw JSON result
plexus skills update code-review     # update one skill
plexus skills update code-review --force
plexus skills update --all           # update every eligible skill
plexus skills update --all --force
```

`check` exits non-zero only when the check itself fails (available updates still exit 0); a single `update` exits non-zero when refused or failed, while `update --all` exits non-zero when any skill fails to update (skipping locally modified or untracked skills does not count as failure), and one failed skill does not stop the rest. `--json` prints the raw core result; `--all` reports updated / unchanged / failed / skipped counts, and prints backup paths and per-agent results for sync-failed skills (a single `update` also prints the backup path and per-agent results on success).

Skill updates currently cover single-skill repos only and do not run on a schedule: checks happen when you open or refresh the Skills page or run the CLI. Multi-skill repos are still rejected by install, and skills installed before source metadata existed are treated as untracked.

## Desktop App

Plexus also includes an Electron desktop app: it is a shell around the existing dashboard that starts or reuses the same local Plexus dashboard server and loads the same dashboard UI in a window. It does not create a second store or duplicate sync / skill-update logic: the canonical store is still `~/.config/plexus/`, and Skills, Skill Market, Rules, MCP, Backups, Team, Settings, and skill updates all work the same as in the browser. Electron's Chromium profile also lives under the Plexus config root, at `~/.config/plexus/desktop/`.

### Entry point and window behavior

- macOS shows a template icon in the menu bar; Windows and Linux show an icon in the system tray.
- Menu items: **Open Plexus**, **Skills**, **Skill Market**, **Rules**, **MCP Servers**, and **Quit Plexus**. Choosing one opens or focuses the main window at that dashboard route.
- Closing the window hides it to the menu bar / tray instead of quitting. Reopening from the menu bar / tray or launching the app again focuses the existing window rather than starting a second instance.
- **Quit Plexus** (or Cmd+Q on macOS) stops the dashboard server the app started and releases its port. If the app reused an external Plexus server that was already running, quitting the app leaves that external server running.
- The app prefers port `7777`; if it is occupied it tries the next free port (scanning up to 20 ports, then falling back to an OS-assigned port). An existing Plexus server found during the scan is reused.
- The tray is best-effort: on hosts without tray / AppIndicator support (for example headless environments), the app logs the failure and continues without a tray icon; the window and dashboard still work.

### Install and release artifacts

The desktop app is not published to npm. Desktop artifacts are built by the release workflow on a `vX.Y.Z` tag push (or a manual dispatch for an existing tag) and attached to the matching GitHub Release after verify, E2E, and npm publish succeed, together with `SHA256SUMS.txt`:

| Platform | Arch | Artifacts |
| --- | --- | --- |
| macOS | arm64 / x64 | `Plexus-<version>-mac-arm64.dmg`, `.zip`; `Plexus-<version>-mac-x64.dmg`, `.zip` |
| Windows | x64 | `Plexus-<version>-win-x64-setup.exe` (NSIS installer) |
| Linux | x64 | `Plexus-<version>-linux-x86_64.AppImage`, `Plexus-<version>-linux-amd64.deb` |

**Artifact availability:** starting with v0.0.20, the desktop pipeline attaches installers to the matching GitHub Release; earlier releases (including v0.0.19) do not include them. Check the Assets of the release you are installing from, and build locally if no installer for your platform is attached.

Install:

- **macOS**: open the `.dmg` (or unzip the `.zip`), move `Plexus.app` to `/Applications`, and launch it.
- **Windows**: run `Plexus-<version>-win-x64-setup.exe` and complete the NSIS installer.
- **Linux**: `chmod +x` the AppImage and run it; install the deb with `sudo apt install ./Plexus-<version>-linux-amd64.deb`, then launch it from the app menu.

**Signing is conditional, not guaranteed:** when repository secrets are configured, the release signs and notarizes macOS builds with a Developer ID and signs Windows builds. No signing secrets are configured in this repository today, so local and CI builds are ad-hoc signed on macOS and unsigned on Windows and may trigger Gatekeeper or SmartScreen warnings. Install steps, signing secrets, local testing notes, and the manual smoke checklist are in [docs/desktop-release.md](./docs/desktop-release.md).

### Local build and development

Packaged builds bundle the CLI and Next.js dashboard (run through Electron's built-in Node runtime), so end users do not need Node.js or a cloned repository. Building from source requires Node.js `^20.19.0 || >=22.12.0` and `npm ci` at the repository root:

```bash
npm ci

# Dev / local launch (Electron starts or reuses the dashboard server)
npm run dev:desktop      # build desktop TypeScript, then launch Electron in dev mode
npm run start:desktop    # launch Electron, preferring an existing production build

# Local packaging: artifacts are written to apps/desktop/release/
npm run dist:desktop                          # current platform + host arch
npm run dist:desktop -- --mac --arm64         # macOS arm64 dmg + zip
npm run dist:desktop -- --mac --x64           # macOS x64 (build on an Intel Mac)
npm run dist:desktop -- --win --x64           # Windows x64 NSIS installer
npm run dist:desktop -- --linux --x64         # Linux x64 AppImage + deb
npm run dist:desktop -- --mac --arm64 --dir   # unpacked .app for local smoke testing
```

`npm run dist:desktop -- <args>` only builds and packages; nothing is uploaded or published (`--publish never`). Packaged builds run production output only, and `--dev` is ignored when packaged. Shippable cross-platform artifacts are built by the release workflow on native runners; cross-packaging on another OS is only suitable as a config check because native dependencies may not match the target platform.

### Current scope and limits

- The desktop app is a shell around the existing dashboard; there is no separate compact menu bar panel yet (tracked as a follow-up).
- There is no launch-at-login / auto-launch and no built-in auto-update; upgrade by installing a newer release artifact.
- Project-level skill workspaces are not part of this release; Plexus still manages user-level config only (project-scoped MCP files are not supported either).
- Windows support in Plexus core remains best-effort; the macOS arm64 packaged app was smoke-tested locally (launch/routes/exit; single-instance lock is also covered by the automated Electron smoke against the development build, while tray interaction remains on the manual checklist), while the macOS x64, Windows, and Linux packaged artifacts are built by the release matrix but have not been manually smoke-tested end to end on those platforms yet. See the manual smoke checklist in [docs/desktop-release.md](./docs/desktop-release.md).
- On hosts without tray support the tray icon may not appear; signing / notarization depends on secrets, so builds are currently ad-hoc / unsigned.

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

- Plexus is local-first.
- Plexus does not execute MCP servers.
- Native files are snapshotted before writes.
- Shared native config files use partial writes: only the Plexus-managed MCP section changes.
- Dedicated MCP files use symlink/copy mode, with the previous file quarantined first.
- Skill updates never overwrite local edits without confirmation or `--force`, and snapshot the previous canonical bundle plus native agent files before replacing anything.
- Skill updates read only the recorded upstream `source.path` and fan out through the store → agents sync; they never run the share-all import path or merge agent-native config.
- The desktop app reuses `~/.config/plexus/` and the same dashboard/API without creating a second store; Electron's Chromium profile also lives under `~/.config/plexus/desktop/`.
- Debug snapshots return metadata only, not file contents.
- Imported MCP `env` values are stored as plaintext in the local personal
  store.
- Do not push `~/.config/plexus/personal/` to a shared team repo without
  reviewing and redacting secrets.

## Development

Requires Node.js `^20.19.0 || >=22.12.0` (`.nvmrc` pins `20.19.6`).

```bash
npm ci
npm run verify
```

`npm run verify` runs Biome, the core / CLI / web / desktop / scripts unit suites, and all workspace builds. Focused commands:

```bash
npm run check
npm run test:core
npm run test:cli
npm run test:web
npm run test:desktop
npm run build --workspace=plexus-agent-config-core
npm run build --workspace=plexus-agent-config-web
```

The browser-level Skills update flow and Electron smoke tests (`npm run test:e2e`) are not part of `verify`: run `npm run build`, install Playwright Chromium, then run the tests; headless Linux needs `xvfb-run -a`. Desktop build and packaging commands are covered in Desktop App above and in [docs/desktop-release.md](./docs/desktop-release.md).

## Current Status

Plexus is alpha software. The local workflows are usable day to day, and the desktop app's build and release pipeline is in place, but there are still sharp edges:

- Skill updates cover only single-skill repos installed from the Skill Market into the personal store; team / native-only / manually created skills have no recorded source and are not updated by the market; multi-skill repos are unsupported; there is no background scheduler.
- Project-level skill workspaces are not part of this release; project-scoped MCP files are not managed either.
- The desktop app is a shell around the existing dashboard: there is no separate compact menu bar panel, no launch-at-login / auto-launch, and no built-in auto-update; signing / notarization depends on secrets, so builds are currently ad-hoc / unsigned.
- Windows support is unverified: Plexus core is best-effort on Windows, and packaged desktop builds have not been manually smoke-tested end to end on Windows or Linux.
- Dashboard PR proposals for team config are not built yet.
- Custom agents are instruction-file registry records only.
- Rules apply currently targets built-in agents only.

## License

[Apache-2.0](./LICENSE)
