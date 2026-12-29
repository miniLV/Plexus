# CLAUDE.md - Plexus

> **For the next Claude Code / Droid / Codex session.** This is the working
> map for Plexus: what the product is, how the repo is shaped today, which
> invariants are load-bearing, and how to validate changes. Read it before
> touching code.

---

## 1. What Plexus Is

Plexus is a **local-only web dashboard** for managing AI agent configuration
on one machine. It centralizes:

- MCP servers
- Skills / command bundles
- User-level instruction files such as `CLAUDE.md` and `AGENTS.md`

Supported built-in agents:

| Agent | MCP file | Skill / prompt dir | MCP mode |
|---|---|---|---|
| Claude Code | `~/.claude.json` | `~/.claude/skills/` | `shared` |
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/commands/` | `exclusive` |
| Codex | `~/.codex/config.toml` | `~/.codex/skills/` | `shared` |
| Gemini CLI | `~/.gemini/settings.json` | `~/.gemini/skills/` | `shared` |
| Qwen Code | `~/.qwen/settings.json` | `~/.qwen/skills/` | `shared` |
| Factory Droid | `~/.factory/mcp.json` | `~/.factory/skills/` | `exclusive` |
| DeepSeek Harness | `~/.dsh/mcp.json` | `~/.dsh/skills/` | `shared` |
| OpenCode | `~/.config/opencode/opencode.json` | `~/.config/opencode/skills/` | `shared` |
| Pi | `~/.pi/agent/mcp.json` | `~/.pi/agent/skills/` | `shared` |

The current package version is tracked in the root `package.json`. All
workspace `package.json` files must stay on the same version:

- `package.json`
- `apps/web/package.json`
- `apps/desktop/package.json`
- `packages/core/package.json`
- `packages/cli/package.json`

Use Git tags / releases and the workspace `package.json` files as the version
source of truth. Do not treat this file as a release ledger.

### Product Contract

Plexus keeps a canonical store under `~/.config/plexus/` and projects it into
agent-native locations with the smallest reversible write:

- **Exclusive MCP files** are rendered into
  `~/.config/plexus/.cache/mcp/<agent>.json`, then linked or copied into the
  agent path.
- **Shared MCP files** are partial-written in place; Plexus rewrites only the
  MCP section and preserves unrelated auth/history/profile keys.
- **Skills** are linked or copied from the Plexus store into each agent's
  native skill directory.
- **Rules** are stored once at
  `~/.config/plexus/personal/rules/global.md`, then linked or copied to
  each built-in agent's native instruction file (`CLAUDE.md`, `AGENTS.md`,
  `GEMINI.md`, or `QWEN.md`).
- **Backups** are taken before syncs, toggles, and dashboard file edits.

### Non-Goals

- Plexus does not execute MCP servers or skills.
- Plexus is not a secrets manager; imported `env` values are plaintext in the
  local store.
- Project-scoped MCP files are not managed yet.
- Windows is best-effort only; macOS/Linux symlink behavior is the baseline.

---

## 2. Repo Layout

```text
Plexus/
├── package.json                  # npm workspaces root; scripts and version
├── package-lock.json
├── tsconfig.base.json             # strict shared TS config
├── biome.json                     # formatter/linter config
├── .nvmrc                         # Node 20.19.6 (supported: ^20.19.0 || >=22.12.0)
├── .gitattributes                 # LF working-tree checkout + binary asset rules
├── .github/workflows/             # ci.yml + publish-npm.yml release orchestrator (+ reusable helpers)
├── README.md
├── CLAUDE.md                      # this file
├── AGENTS.md                      # agent-facing instructions if present
├── playwright.config.ts           # Playwright project: web (Chromium); desktop shell tested in Rust/Vitest
├── apps/
│   ├── desktop/                   # Tauri 2 shell + Node-side staging/packaging helpers
│   │   ├── src-tauri/
│   │   │   ├── src/
│   │   │   │   ├── main.rs / lib.rs  # Tauri entry + plugin setup
│   │   │   │   ├── app.rs            # window/tray/route wiring, single-instance focus
│   │   │   │   ├── server.rs         # Node sidecar start/stop + lifecycle
│   │   │   │   ├── shell_path.rs     # restores login-shell PATH for CLI agent detection
│   │   │   │   ├── probe.rs          # loopback port scan + Plexus detection
│   │   │   │   ├── config.rs         # env/arg resolution, paths, launch env
│   │   │   │   ├── navigation.rs     # same-origin / external-link policy
│   │   │   │   └── tray.rs           # tray routes + menu template + update action
│   │   │   ├── tauri.conf.json       # resource target "plexus", externalBin "binaries/node", Sparkle framework
│   │   │   ├── Cargo.toml / Cargo.lock
│   │   │   ├── ui/index.html         # loading + error page (frontendDist)
│   │   │   ├── icons/                # app icons + tray template/color icons
│   │   │   ├── capabilities/, build.rs, entitlements.plist
│   │   │   └── resources/ + binaries/ + Sparkle.framework + Info.plist  # generated staging (gitignored)
│   │   ├── src/
│   │   │   ├── targets.ts            # platform/arch -> Rust target triple + validation
│   │   │   ├── node.ts               # Node 20.19.6 dist mapping + download/cache/extract
│   │   │   ├── staging.ts            # Next standalone -> resources/plexus; prune sharp/@img
│   │   │   ├── packaging.ts          # Tauri config validation + build args
│   │   │   ├── artifacts.ts          # Tauri output -> release names; macOS ditto zip
│   │   │   ├── sparkle.ts            # Sparkle download/cache, Info.plist, appcast helpers
│   │   │   ├── dev.ts                # dev launcher env
│   │   │   └── fs-utils.ts
│   │   ├── test/                     # Vitest for staging/node/targets/packaging/artifacts/Sparkle
│   │   ├── scripts/
│   │   │   ├── stage.mjs             # stage runtime + Node sidecar + macOS Sparkle framework
│   │   │   ├── dev.mjs               # stage + tauri dev
│   │   │   ├── appcast.mjs           # sign macOS update zip + write appcast-<arch>.xml
│   │   │   └── package.mjs           # build + stage + tauri build + rename artifacts
│   │   ├── assets/ + build/          # legacy Electron icon/tray assets (Tauri icons are canonical)
│   │   └── package.json
│   └── web/                       # Next.js App Router dashboard
│       ├── app/
│       │   ├── layout.tsx         # shell: sidebar, topbar, theme provider
│       │   ├── page.tsx           # dashboard
│       │   ├── rules/page.tsx
│       │   ├── mcp/page.tsx
│       │   ├── skills/page.tsx
│       │   ├── market/page.tsx     # skills marketplace (GitHub-star ranked)
│       │   ├── mirror/page.tsx
│       │   ├── spread/page.tsx    # redirects to /mirror
│       │   ├── agents/[id]/page.tsx
│       │   ├── backups/page.tsx
│       │   ├── debug/page.tsx
│       │   ├── team/page.tsx
│       │   ├── settings/page.tsx
│       │   └── api/               # thin route handlers around plexus-agent-config-core
│       │       ├── market/route.ts
│       │       ├── market/install/route.ts
│       │       ├── skills/updates/route.ts  # skill update check/apply
│       │       └── rules/route.ts
│       ├── components/
│       │   ├── agent-icon.tsx     # local brand icons + AgentName helper
│       │   ├── app-sidebar.tsx
│       │   ├── app-topbar.tsx
│       │   ├── agent-detail.tsx
│       │   ├── backups-panel.tsx
│       │   ├── custom-agents-panel.tsx
│       │   ├── debug-panel.tsx
│       │   ├── import-banner.tsx
│       │   ├── mcp-editor.tsx
│       │   ├── mirror-panel.tsx
│       │   ├── rules-panel.tsx
│       │   ├── settings-panel.tsx
│       │   ├── skills-editor.tsx  # skills table + update statuses/actions
│       │   ├── skills-market.tsx
│       │   ├── sync-button.tsx
│       │   ├── team-panel.tsx
│       │   └── ui/
│       ├── styles/tokens.css
│       ├── lib/agent-metadata.ts  # shared display names / short labels
│       ├── lib/skill-updates.ts   # pure update view-model for /skills
│       ├── lib/version.ts
│       ├── test/skill-updates.test.ts      # vitest unit tests for the view-model
│       ├── test/skills-updates-route.test.ts  # vitest API-route status/validation tests
│       ├── vitest.config.ts
│       └── package.json
├── packages/
│   ├── core/                      # all filesystem and sync logic; no React
│   │   ├── src/
│   │   │   ├── types.ts
│   │   │   ├── store/             # ~/.config/plexus store I/O
│   │   │   ├── agents/            # detection, inspection, adapters
│   │   │   ├── sync/
│   │   │   ├── rules/
│   │   │   ├── effective/
│   │   │   ├── import/
│   │   │   ├── spread/
│   │   │   ├── backup/
│   │   │   ├── team/
│   │   │   ├── market/             # GitHub skills market: search, install + provenance, update checks
│   │   │   ├── debug/
│   │   │   └── index.ts
│   │   ├── test/                  # vitest safety tests
│   │   └── package.json
│   └── cli/
│       ├── src/bin.ts             # `plexus` command
│       ├── src/start.ts           # dashboard bootstrap: web dir lookup, port/mode/host parsing, next spawn
│       ├── test/                  # vitest tests for start bootstrap + skills commands
│       └── package.json
├── e2e/                           # Playwright browser E2E (not in `verify`)
│   ├── package.json               # nested ESM marker for Playwright test files
│   ├── support/                   # build guard, isolated HOME, port/process cleanup, Next server harness
│   └── web/skills-update.spec.ts  # Skills update + MCP agent-override browser flow
├── docs/refactor/                 # PRD, design, architecture, mockups
├── docs/desktop-release.md        # desktop build/signing/release + smoke checklist
├── examples/team-config-template/
└── scripts/
    ├── bump.mjs                   # synchronized patch bump (manifests, lockfile, Cargo)
    ├── version-files.mjs          # shared versioned manifests + internal pins + Cargo files
    ├── release-assets.mjs         # artifact set + SHA256SUMS + release asset-name guards
    ├── release-npm.mjs            # verified npm pack/publish gate
    ├── verify-release.mjs         # GitHub Release timestamp guard
    ├── release-commit.mjs
    └── ship.mjs                   # verify + bump + commit + tag + push
```

### Workspace Conventions

- TypeScript is strict and ESM-only.
- Local imports in TS use `.js` extensions.
- `apps/web` and `packages/cli` depend on `plexus-agent-config-core` with an exact version
  pin matching the monorepo version.
- `apps/desktop` is a private Tauri 2 workspace. Unlike the old Electron shell it
  does not depend on the CLI; it stages the Next.js `standalone` dashboard plus a
  bundled Node 20.19.6 sidecar under `<resources>/plexus` (see section 7).
  `apps/desktop/src-tauri/{target,gen,resources,binaries}`, `apps/desktop/.cache/`,
  and `apps/desktop/release/` are gitignored generated outputs. Do not add a
  second store or duplicate sync/API logic in the desktop shell.
- Tauri's bundle version comes from `apps/desktop/package.json` via
  `"version": "../package.json"`; `src-tauri/Cargo.toml` and `Cargo.lock` carry
  the same version and are updated by `scripts/bump.mjs`. Keep them in sync.
- `packages/core` must stay free of React, Next.js, DOM, or browser-only APIs.
- `packages/cli` must stay independent of `apps/desktop`.
- Prefer small, surgical changes. Do not refactor adjacent code unless the
  user asked or the change is required for the task.

Known local-dev quirk: running `next dev` may rewrite
`apps/web/next-env.d.ts` from `.next/types/routes.d.ts` to
`.next/dev/types/routes.d.ts`. Treat that as generated noise unless the task is
specifically about Next.js type generation.

---

## 3. Critical Mental Models

### 3.1 Three Layers of State

```text
                   dashboard effective view
                 (authority + effectiveAgents)
                             ▲
                             │ computed by effective/index.ts
        ┌────────────────────┴────────────────────┐
        │                                         │
        ▼                                         ▼
Plexus canonical store                    native agent files
~/.config/plexus/                         ~/.claude.json
├── team/                                 ~/.cursor/mcp.json
├── personal/                             ~/.codex/config.toml
├── .cache/mcp/                           ~/.factory/mcp.json
└── backups/                              skills dirs
        ▲                                         │
        └──── import/from-agents.ts reads native ─┘
```

Do not conflate these:

1. **Store state** lives under `~/.config/plexus/team` and
   `~/.config/plexus/personal`.
2. **Native state** is what each agent currently reads from its own path.
3. **Effective state** is the dashboard's union of store and native state.

Current effective rows are intentionally simple:

```ts
authority: "team" | "personal" | "native";
effectiveAgents: AgentId[];
nativeAgents: AgentId[];
enabledAgents?: AgentId[];
```

The old `synced` / `divergent` mental model still appears in some UI badge
names, but `packages/core/src/effective/index.ts` does **not** currently
compare byte-level or value-level divergence. If you add a divergence diff UI,
do it deliberately in `effective/` and update this file.

### 3.2 Hybrid MCP Sync

`packages/core/src/store/paths.ts` declares `AGENT_PATHS` and each agent's
`mcpFileMode`.

#### Exclusive Mode: Cursor, Factory Droid

These files are treated as dedicated MCP files.

1. Render merged store entries to
   `~/.config/plexus/.cache/mcp/<agent>.json`.
2. Replace the agent file with a symlink to that cache when possible.
3. Fall back to copy if symlinks fail.

Implementation: `packages/core/src/agents/adapters/json-mcp.ts`
`writeExclusive()`.

Important nuance: exclusive mode still preserves native MCP IDs that Plexus
does not manage by reading the current file first and carrying those entries
forward.

#### Shared Mode: Claude Code, Codex, Gemini CLI, Qwen Code, DeepSeek Harness, OpenCode, Pi

These files contain auth, history, profiles, and other agent-owned state.
Plexus must never replace the whole file.

- Claude Code / Gemini CLI / Qwen Code / DeepSeek Harness / Pi JSON: rewrite only
  `mcpServers`.
- Codex TOML: rewrite only `mcp_servers`.
- OpenCode JSON: rewrite only `mcp` (its `mcpServers`-less shape needs the
  dedicated adapter below).
- Managed IDs disabled for the agent are removed from that MCP section.
- Unmanaged native MCP IDs are preserved.

Implementation:

- JSON: `packages/core/src/agents/adapters/json-mcp.ts` `writeShared()`
- TOML: `packages/core/src/agents/adapters/codex.ts`
- OpenCode: `packages/core/src/agents/adapters/opencode.ts`

Tests:

- `packages/core/test/partial-write-json.test.ts`
- `packages/core/test/partial-write-toml.test.ts`
- `packages/core/test/opencode.test.ts`
- `packages/core/test/pi.test.ts`

### 3.3 Skills Sync

Skills are directory-based and are treated as exclusive per skill ID.

- Store format: `~/.config/plexus/<layer>/skills/<id>/SKILL.md` (agent-native
  frontmatter only; per-skill `enabledAgents` and optional market `source`
  metadata live in the sibling `.plexus.json` sidecar so `SKILL.md` stays clean
  for strict agents like Codex)
- Claude Code target: `~/.claude/skills/<id>`
- Cursor target: `~/.cursor/commands/<id>`
- Codex target: `~/.codex/skills/<id>`
- Gemini CLI target: `~/.gemini/skills/<id>`
- Qwen Code target: `~/.qwen/skills/<id>`
- Factory Droid target: `~/.factory/skills/<id>`
- DeepSeek Harness target: `~/.dsh/skills/<id>`
- OpenCode target: `~/.config/opencode/skills/<id>`
- Pi target: `~/.pi/agent/skills/<id>`

Market-installed skills record provenance in `.plexus.json`: `provider`
(`github`), `repo` (`owner/repo`), `ref`, best-effort `commit`, the selected
`SKILL.md` `path`, `installedAt`, and a deterministic `fingerprint` of the
canonical bundle. The fingerprint hashes sorted relative file paths and bytes,
excluding `.plexus.json` and `.DS_Store`. Sidecar rewrites (`writeSkill`,
toggles, imports) preserve existing `source` unless new metadata is supplied;
skills without `source` (pre-existing, manual, team-layer) load and sync
normally. Helpers live in `packages/core/src/store/skills.ts`
(`readSkillSidecar`, `writeSkillSidecar`, `writeSkillSourceMetadata`,
`computeSkillBundleFingerprint`, `stageSkillBundle`, `commitStagedSkillBundle`).
Upstream update checks and the safe apply flow live in
`packages/core/src/market/update.ts` (see 4.9). The dashboard Skills page
surfaces those checks and one-click updates (see 4.9 and 6).

An update never overwrites local bundle edits unless `force` is passed for
that skill. Apply resolves the recorded `source.path` (it does not rediscover
the repo layout), downloads the resolved upstream commit, validates `SKILL.md`,
swaps the whole canonical bundle (removing stale files) while preserving
`enabledAgents`, writes the refreshed commit/fingerprint/installedAt to
`.plexus.json`, snapshots the previous canonical bundle plus native agent files
with `snapshotSkillUpdate()`, and fans out through `runSync()` — not
`runShareAll()`.

Install and update share one upstream `SKILL.md` parser/validator
(`packages/core/src/market/skill-file.ts` `parseSkillFile`): both require YAML
frontmatter with a non-empty `name`, so a skill installed from a repo can always
be updated from the same layout. Both also validate tarball containment with
`resolveContainedPath()` / `assertBundleContained()` in `market/source.ts`: the
selected `SKILL.md` and every sibling resource symlink must resolve inside the
extracted repository (a symlinked parent directory or escaping resource link is
rejected before any read/copy or store write).

Codex-native slash-command skills carry `disable-model-invocation: true` in
their frontmatter. OpenCode has no such field, so the OpenCode adapter projects
them as **commands** (`~/.config/opencode/commands/<id>.md`) instead of
auto-invoked skills. The command file keeps only a `description` frontmatter
field and the skill body; it is written to
`~/.config/plexus/.cache/commands/<id>.md` and symlinked into the commands dir.

The Plexus store is part of the skill union, not just a sync output. A skill
created directly under `~/.config/plexus/personal/skills/<id>` is already a
canonical source item. `runShareAll()` unions:

```text
Plexus personal/team store + native agent skills = canonical Plexus union
```

Native-only skills are imported into the personal layer, including bundled
resources such as `scripts/`, `references/`, `assets/`, and `agents/`.
If the same skill ID exists in Plexus and a native agent with different bundle
content, Plexus wins by default and the preview should surface a conflict
instead of silently treating an agent as the source of truth.

`placeLinkOrCopy()` is the shared helper. If a real file or directory already
exists at the target, it is quarantined under
`~/.config/plexus/backups/_collisions/` before the link/copy is placed.

### 3.4 Global Rules Sync

Rules are the product answer to "one instruction file for every AI tool."

- Canonical file: `~/.config/plexus/personal/rules/global.md`
- Claude Code target: `~/.claude/CLAUDE.md`
- Cursor target: `~/.cursor/AGENTS.md`
- Codex target: `~/.codex/AGENTS.md`
- Gemini CLI target: `~/.gemini/GEMINI.md`
- Qwen Code target: `~/.qwen/QWEN.md`
- Factory Droid target: `~/.factory/AGENTS.md`
- DeepSeek Harness target: `~/.dsh/AGENTS.md`
- OpenCode target: `~/.config/opencode/AGENTS.md`
- Pi target: `~/.pi/agent/AGENTS.md`

Implementation:

- Store I/O: `packages/core/src/store/rules.ts`
- Status/apply/import: `packages/core/src/rules/index.ts`
- API: `apps/web/app/api/rules/route.ts`
- UI: `apps/web/app/rules/page.tsx` and
  `apps/web/components/rules-panel.tsx`

Apply behavior:

1. Require a personal canonical rules file.
2. Skip agents that are not installed or disabled in `config.yaml`.
3. Snapshot an existing target instruction file with `snapshotSingleFile()`.
4. Quarantine a real target file under `backups/_collisions/`.
5. Place a symlink to the canonical rules file, falling back to copy if
   symlinks fail.

Rules apply is intentionally separate from MCP/skills `runSync()` so a user
can edit and apply operating instructions without rewriting MCP state.

### 3.5 Store Merge Rules

The store has two layers:

- `team`: cloned/pulled from a Git repo, treated as read-only by the normal UI
- `personal`: local user-owned overrides and additions

`packages/core/src/store/merge.ts` gives personal entries precedence over team
entries with the same ID.

Team rows are disabled in the MCP/Skills table UI. The core toggle functions
can create personal overrides for team entries, but the current UI chooses the
safer path: propose changes through the team repo instead.

---

## 4. Main Workflows

### 4.1 Sync

Entry points:

- `GET /api/sync`: preview the one-click share-all plan
- `POST /api/sync`: run the one-click share-all flow
- `plexus sync`
- Sync button and add-row flows that explicitly call `/api/sync`

Core functions in `packages/core/src/sync/index.ts`:

- `runSync()` applies the current Plexus store to selected targets.
- `previewShareAll()` inspects the Plexus store plus native MCPs, skills, and
  rules, builds a union preview, and reports same-ID conflicts.
- `runShareAll()` imports native-only config into the personal store, keeps
  Plexus-store entries authoritative for existing IDs, enables the union for
  every target, then applies MCP/skills/rules.

`runSync()` flow:

1. Read `~/.config/plexus/config.yaml`.
2. Detect installed agents.
3. Snapshot native MCP files, existing native skill bundles, and OpenCode
   command projections with `snapshotAgentConfigs()`.
4. Run `cleanupLegacyResidue()`.
5. Read team + personal MCPs and skills.
6. Merge team + personal.
7. Apply adapters for enabled, installed targets.

`runShareAll()` is the user-facing foolproof mode. Normal sync does not ask the
user to choose a source: Plexus personal/team store and native agent config are
merged as a union. Source selection is only a conflict-resolution affordance
for same-ID native-native conflicts. If the user does not pick one, the native
priority order is:

```text
codex → claude-code → cursor → gemini-cli → qwen-code → factory-droid → deepseek → opencode → pi
```

If Plexus already has an item with the same ID, the Plexus version is the
default winner. The preview should expose that as `preferredSource: "plexus"`;
an agent preference must not overwrite an existing Plexus store item.

Skill updates intentionally do not use `runShareAll()`: `applySkillUpdate()`
fans the store out through `runSync()`, so native config is never imported or
conflict-resolved during an update.

### 4.2 Import

Entry points:

- `GET /api/import`: preview only
- `POST /api/import`: write previewed items into personal store
- `<ImportBanner />`

Implementation:

- `packages/core/src/import/from-agents.ts`
- `packages/core/src/import/index.ts`

Candidate kinds:

- `new`: ID is not in the store; write a new personal entry.
- `extend`: ID exists in store, but at least one native source agent is
  missing from `enabledAgents`; append those agents.
- `managed`: not returned by the public preview; already covered.

Current import logic reads real skill directories. If symlink-aware import is
extended, it must not claim user-owned external skill links as Plexus-managed.

### 4.3 Toggle Per Agent

Entry points:

- `POST /api/mcp/[id]/toggle`
- `POST /api/skills/[id]/toggle`

Implementation: `packages/core/src/effective/index.ts`.

Behavior:

- Native-only items are promoted into the personal layer on first toggle.
- Promote syncs every native source agent plus the target agent, so those
  agents start reading the canonical Plexus copy.
- Non-promote toggles sync the affected agent.
- Each toggle snapshots native MCP files and existing native skill bundles before
  adapter writes.

### 4.4 Mirror

The old "Spread" concept is now exposed as `/mirror`; `/spread` redirects.
The API is still named `/api/spread`.

Entry points:

- `GET /api/spread?from=<agent>&to=<agent>`: preview
- `POST /api/spread`: apply

Implementation: `packages/core/src/spread/index.ts`.

Mirror computes the effective source set, writes missing items into the
personal layer or adds the target to `enabledAgents`, then syncs the target.

Current safety gap: `applySpread()` calls the target adapter directly and does
not call `snapshotAgentConfigs()` first. This should be fixed before treating
Mirror as fully compliant with the backup invariant.

### 4.5 Team Subscription

Team Git support is no longer just a stub, but it is still a beta flow.

Entry points:

- `plexus join <git-url>`
- `plexus pull`
- `plexus status`
- `GET /api/team`
- `POST /api/team` with `{ action: "join" | "pull" }`
- `/team`

Implementation: `packages/core/src/team/git.ts`.

Current behavior:

- `joinTeam(url)` clones the repo into `~/.config/plexus/team/`.
- If the same repo is already configured, it runs `git pull --ff-only`.
- If `team/` exists but is not a Git repo, it renames it to
  `team.plexus-backup-<timestamp>` before clone.
- `pullTeam()` runs `git pull --ff-only`.
- `teamStatus()` fetches and reports ahead/behind when upstream is available.

Still missing:

- one-click PR proposal from dashboard
- conflict UI when team and personal entries share an ID
- leave/switch team flow
- periodic refresh

### 4.6 Custom Agents

Settings includes an Agent Catalog plus a custom-agent lite registry.

Implementation:

- `packages/core/src/store/custom-agents.ts`
- `packages/core/src/agents/catalog.ts`
- `GET /api/agent-catalog`
- `GET/POST /api/custom-agents`
- `DELETE /api/custom-agents/[id]`
- `apps/web/components/custom-agents-panel.tsx`

Storage: `~/.config/plexus/personal/custom-agents.json`.

Scope today:

- add/remove a custom agent record
- store ID, display name, instruction file path, optional note
- list common market tools as either `full sync` built-ins or manual presets
  (Windsurf, Kiro, VS Code Copilot, Cline, Roo Code, Kilo Code, Continue,
  Aider, Amp, OpenHands, Zed AI)

Out of scope today:

- MCP sync for custom agents
- skills sync for custom agents
- custom-agent detail page or file editor integration

Do not imply custom agents are fully managed until those routes/components
exist.

### 4.7 Debug Snapshot

The Debug page is intentionally metadata-only.

Implementation:

- `packages/core/src/debug/index.ts`
- `GET /api/debug`
- `/debug`

It reports path existence, kind, size, mtime, symlink targets, and directory
entry counts. It must not read or return file contents because native config
files may contain secrets.

### 4.8 Rules

Entry points:

- `GET /api/rules`: status
- `PUT /api/rules`: save personal baseline
- `POST /api/rules` with `{ action: "apply" }`
- `POST /api/rules` with `{ action: "import", agentId }`
- `/rules`

Implementation: `packages/core/src/rules/index.ts`.

The Rules page lets the user edit one shared baseline, save it, import from an
agent's current instruction file, and apply the saved baseline to all
available built-in agents. The status model reports installed/enabled state,
target path, symlink target, and whether target contents match the canonical
rules file.

### 4.9 Skill Updates

Core: `packages/core/src/market/update.ts`.

Entry points:

- `GET /api/skills/updates` (all personal skills) and
  `GET /api/skills/updates?id=<id>` (one skill)
- `POST /api/skills/updates` with `{ id, force? }` to update one skill, or
  `{ all: true, forceIds?: string[] }` to update every eligible skill, forcing
  only the explicitly confirmed skill ids
- Skills page `/skills`: status badges, per-skill Update, Update all, and
  refresh-after-update (see below)
- `plexus skills check [id] [--json]`
- `plexus skills update <id> [--force]`
- `plexus skills update --all [--force]`

Core functions: `checkSkillUpdate(id)`, `checkSkillUpdates()`,
`applySkillUpdate({ id, force })`, `applySkillUpdates({ force?, forceIds? })`.
`force` on the batch API is the explicit CLI escape hatch
(`plexus skills update --all --force`); the browser/API batch path uses
`forceIds`.

Skills page UI: `apps/web/components/skills-editor.tsx` merges
`GET /api/skills/effective` with `GET /api/skills/updates` through the pure
view-model in `apps/web/lib/skill-updates.ts` (unit-tested in
`apps/web/test/skill-updates.test.ts`). The page uses a compact title + count
header with the search/filter and action controls on the same row (no page
description), matching the MCP page. The panel checks updates on mount and
on Refresh; per-row status is one of update available, local modified, up to
date, untracked, check failed, or checking. The table has Skill / Layer /
Current / Latest / Action columns: Current shows the installed commit (plus a
Local modified badge), Latest shows the upstream commit plus the status badge
and any untracked/error hint, and Action holds Update/Update…/Reset… plus
delete. Agent checkbox columns are collapsed behind the **Agent overrides**
toggle by default; when collapsed, rows that are not enabled for every
installed agent show a Custom marker (and the toggle shows the custom count).
Team/native effective rows and personal skills without recorded source
(`no-source`) are untracked: they show why they cannot be updated and never
offer an Update action. Update-available
rows send `{ id }`; locally modified rows open an explicit confirmation naming
the skill (and whether upstream also moved) before sending `{ id, force: true }`.
Update all is planned from the same view: it covers update-available and
modified rows, calls `{ all: true }` when every eligible skill is clean, and
otherwise asks for confirmation listing every skill whose local changes could be
replaced (modified rows, plus locally modified rows whose check failed, since
apply retries their upstream check), then sends `{ all: true, forceIds: [...] }`
with exactly those confirmed ids. The API rejects a blanket
`{ all: true, force: true }`, so a clean skill that is edited after the check
still hits the local-modification guard and is skipped instead of overwritten.
Batch results report updated, unchanged, failed, sync-failed, and skipped
(local-modified vs untracked) entries; single results distinguish updated,
unchanged, sync-failed (store written, agent sync failed), and failed without
writes. Every update attempt refreshes effective rows and update checks. The
existing add/delete/toggle actions, `/api/sync`, and the Dashboard Sync CTA
remain unchanged — the update action is additive. All Skills page copy is
localized in English and Chinese.

Check model (one entry per personal skill, including untracked ones):

```ts
status: "up-to-date" | "update-available" | "modified" | "no-source" | "error";
localModified: boolean; // current bundle fingerprint !== recorded fingerprint
updateAvailable: boolean; // resolved upstream commit !== recorded commit
```

- When an install could not record a `commit` (best-effort GitHub commit
  lookup), check downloads and validates the upstream revision and compares its
  staged bundle fingerprint with the installed fingerprint. A clean, unchanged
  skill reports up-to-date instead of update-available; a genuinely different
  upstream content reports update-available and records the commit on apply.
- `modified` takes precedence over `update-available`; both flags stay truthful.
- Deleted repos, missing refs, GitHub rate limits, and invalid recorded source
  paths produce `status: "error"` with a visible `error` and `code`.

Apply behavior:

1. Untracked skills and unknown ids fail without writes; a locally modified
   bundle is refused (`local-modified`) unless `force` is passed.
2. Resolve the recorded repo/ref on GitHub and download the resolved commit.
3. Read only the recorded `source.path` (never rediscover the repo layout);
   the resolved file and its sibling resources must remain inside the extracted
   repository (realpath containment), and a missing or invalid `SKILL.md` fails
   without touching the store or agents.
4. Stage the new bundle (serialized `SKILL.md`, sibling resources, sidecar with
   preserved `enabledAgents` and refreshed `commit`, `fingerprint`,
   `installedAt`), snapshot the previous canonical bundle plus native agent
   files with `snapshotSkillUpdate()`, then atomically swap the canonical
   directory so stale files are removed.
5. Fan out through `runSync()` (the store -> agents sync path) and return
   per-agent `SyncResult[]`. `runShareAll()` / import are not used, so
   native-only config is never imported during an update.
6. Upstream, validation, staging, and backup failures leave the store and
   native agents untouched. Sync failures after the store write are reported as
   `sync-failed` with `updated: true` and the backup path.
7. A successful update records **two** snapshots by design: the explicit
   `snapshotSkillUpdate()` snapshot (returned as `backup`; previous canonical
   bundle with `agent: null` plus native agent files) is taken before the swap,
   then `runSync()` takes its own regular snapshot of native configs. Both are
   kept for now; tests assert the pre-update snapshot contents and the presence
   of the sync snapshot rather than exact global counts.

Out of scope: multi-skill repositories and updating skills with no tracked
source.

`POST /api/skills/updates` status codes: `404` unknown skill, `409` local
modifications without `force`, `422` invalid/missing source or `SKILL.md`,
`502` upstream/rate-limit failure, `500` store or sync failure; `{ all: true,
forceIds }` returns `200` with per-skill `results` and `skipped` entries.
Malformed or non-object JSON bodies, malformed `forceIds`, `forceIds` without
`all: true`, and blanket `{ all: true, force: true }` return `400` before any
core write.

`plexus skills update` prints the `backup` path and per-agent results for
`sync-failed` outcomes (`updated: true`), so a partial update reports what
changed and where to restore from. `--json` always prints the raw core result.

---

## 5. Backup And Safety Invariants

The backup module is load-bearing:

`packages/core/src/backup/index.ts`

### Core APIs

```ts
snapshotAgentConfigs({ reason });
snapshotSkillUpdate({ skillId, skillDir, reason });
snapshotSingleFile(absPath, reason);
listBackups();
restoreSnapshot(id);
quarantineCollision({ agent, sourcePath });
cleanupLegacyResidue();
```

`snapshotAgentConfigs()` and `snapshotSkillUpdate()` both snapshot native agent
MCP files, native skill bundles, and OpenCode command projections
(`~/.config/opencode/commands/*.md`, which `runSync()` can rewrite during an
update). `snapshotSkillUpdate()` additionally captures the canonical skill
bundle being replaced (manifest entry with `agent: null`). It throws when the
canonical bundle cannot be copied so callers abort before writing.

### Backup Layout

```text
~/.config/plexus/backups/
├── 2026-04-30T06-00-00-000Z/
│   ├── manifest.json
│   ├── _reason.txt
│   ├── claude-code-mcp.json
│   ├── cursor-mcp.json
│   ├── codex-mcp.toml
│   ├── opencode-command-example.md
│   ├── claude-code-skill-example.<hash>/
│   └── personal-skill-example.<hash>/   # canonical bundle (skill updates)
├── _collisions/
└── _legacy-residue/
```

### Invariants

1. **Snapshot before native writes.** Any write outside
   `~/.config/plexus/` needs a backup path or an explicit reason why it is
   safe.
2. **Never follow a symlink when removing.** Use `lstat` first. If it is a
   symlink, `unlink` the link. If it is a real directory, then `rm -r`.
   Canonical skill bundle removal (`deleteSkill()`, `moveDirectory()` EXDEV
   cleanup, and `commitStagedSkillBundle()` old-bundle cleanup) goes through
   `safeRemove()` for this reason.
3. **No inline `.plexus-backup-*` residue.** Real collisions belong under
   `backups/_collisions/`, not next to agent files.
4. **Restore is destructive by design.** `restoreSnapshot()` removes the
   current file/symlink/directory and writes the backed-up file bytes or copied
   directory back to the original path. Directory symlinks are recreated when
   possible, falling back to the copied directory snapshot. Snapshotted OpenCode
   command projections are restored as regular files carrying the captured
   bytes, because the Plexus command-cache target may have been rewritten by
   the update.
5. **Ring buffer keeps 20 snapshot directories.** `_collisions` and
   `_legacy-residue` live under the same backup root; be careful changing
   pruning behavior.
6. **Instruction file edits snapshot first.** The agent file editor calls
   `snapshotSingleFile()` before saving `CLAUDE.md`, `AGENTS.md`, or other
   allowed text files.
7. **Tracked skill updates snapshot first.** `applySkillUpdate()` calls
   `snapshotSkillUpdate()` before replacing the canonical bundle, so the
   previous canonical bundle and affected agent files are restorable from one
   snapshot. Never publish a partial update after a failed backup. A successful
   update also lets `runSync()` take its regular native-config snapshot after
   the canonical swap; the pre-update snapshot returned as `backup` is the
   recovery point for the previous canonical bundle.

### File Edit Route Safety

`apps/web/app/api/agent/[id]/file/route.ts` currently:

- allows built-in agent IDs only
- resolves paths under the user's home directory
- blocks `~/.ssh` and `~/.aws`
- snapshots before PUT

Despite the route comment, the code does **not** currently restrict edits to
known agent roots. If you tighten this, update the route, UI expectations,
and this file together.

---

## 6. UI Architecture

The app is a local Next.js App Router dashboard.

Top-level navigation in `apps/web/components/app-sidebar.tsx`:

```text
Workspace:
  Dashboard
  Rules
  MCP Servers
  Skills
  Skill Market
  Mirror

Configuration:
  Backups
  Debug
  Team (1.1 beta)
  Settings
```

### Dashboard `/`

Server component:

- `detectAgents()`
- `getEffectiveMcp()`
- `getEffectiveSkills()`
- `teamStatus()`

Shows:

- Sync CTA (`SyncButton`) with smart merge preview, preferred primary source
  picker, and modal result summary
- detected built-in agents only; missing supported agents are intentionally
  hidden from the main dashboard
- branded agent names through `AgentName` / `AgentIcon`
- rules target sync count
- MCP/skill counters by authority
- team update callout when subscribed and behind
- recent activity placeholder

### Agent Detail `/agents/[id]`

Valid IDs are built-ins only.

Core source: `packages/core/src/agents/inspect.ts`.

Shows:

- conventional instruction file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, or
  `QWEN.md` depending on the agent)
- skill entries with `Plexus-owned` vs `agent-local`
- MCP file status, mode, size, mtime, symlink target

The file viewer/editor modal lives in `apps/web/components/agent-detail.tsx`.
Edits go through `/api/agent/[id]/file`, which snapshots first.

### Rules `/rules`

Component: `apps/web/components/rules-panel.tsx`.

Current behavior:

- edit the personal canonical rules file
- save through `PUT /api/rules`
- apply to all installed, enabled built-in agents through `POST /api/rules`
- import one agent's current instruction file into the personal baseline
- show target status as linked, in sync, drift, missing, disabled, or not
  installed

### MCP Servers `/mcp`

Component: `apps/web/components/mcp-editor.tsx`.

Current behavior:

- compact title + count header with Agent overrides / Add MCP on the same
  row; no page-level description; all copy is localized EN/ZH via `useLanguage`
- table rows come from `getEffectiveMcp()`
- table columns are ID / Layer / Command / Action; per-agent checkbox columns
  are collapsed behind the **Agent overrides** toggle by default (same pattern
  and styling as Skills, in-memory expand state)
- collapsed rows that are not enabled for every installed agent show a Custom
  marker, and the toggle label includes the custom-row count
- personal rows can be toggled or deleted
- native rows can be toggled, which promotes them to personal
- team rows are read-only in the UI
- adding a row writes the personal MCP list through `/api/mcp`, then syncs
- MCP has no upstream version/source metadata, so the page intentionally has no
  current/latest or Update action

### Skills `/skills`

Component: `apps/web/components/skills-editor.tsx`.

Current behavior mirrors MCP, plus the market update workflow:

- compact title + count header (search / Agent overrides / Add Skill on the
  same row); no page-level description
- rows come from `getEffectiveSkills()`
- native rows promote to personal on toggle
- personal rows can be created/deleted
- team rows are read-only in the UI
- created skills generate `SKILL.md` frontmatter automatically
- a "Market updates" panel checks `GET /api/skills/updates` on mount and via
  Refresh
- the table shows Current and Latest version columns (short commit SHAs) with
  per-row status badges/hints: current carries Local modified; latest carries
  Update available, Up to date, Untracked, or Check failed; the Action column
  keeps Update/Update…/Reset… and the delete button on the far right
- Claude/Cursor/Codex/etc. checkbox columns are collapsed behind the **Agent
  overrides** toggle by default; expanded state is in-memory only. Collapsed
  rows that are not enabled for every installed agent show a Custom marker,
  and the toggle label includes the custom-row count to avoid hiding per-agent
  deviations
- update-available rows offer a one-click Update; locally modified rows offer
  Update…/Reset… and require an explicit confirmation dialog before sending
  `force: true`; untracked rows offer no update and explain why
- Update all updates every eligible skill (update-available plus modified,
  with a confirmation dialog listing every skill whose local edits could be
  replaced; the confirmed ids are sent as `forceIds`, including locally modified
  rows whose check failed) and reports updated / unchanged / failed / skipped
  counts; both single and batch outcomes include sync failures after a store
  write
- after any update the page refreshes effective rows and update checks; a
  native-to-personal promotion also re-checks statuses
- English and Chinese copy is built into the component via `useLanguage()`
- the add/delete/toggle flows and the Dashboard Sync CTA remain unchanged;
  `e2e/web/skills-update.spec.ts` covers the Skills update flow plus the
  collapsed/expanded Agent overrides behavior and persistence of custom
  per-agent config for both Skills and MCP

The pure merge/planning/result-parsing logic lives in
`apps/web/lib/skill-updates.ts` and is covered by
`apps/web/test/skill-updates.test.ts` (`npm run test:web`). The update API's
status mapping and validation are covered by
`apps/web/test/skills-updates-route.test.ts`. The browser flow is covered by
`e2e/web/skills-update.spec.ts` (Playwright + real Next server + temp HOME; only
`/api/skills/updates` is intercepted, so no live GitHub; MCP toggle/delete hit
the real APIs against the temp store). The view-model tests include the safety
rule that team/native rows and personal skills without a check result or
recorded source are treated as untracked and never offer an update.

### Market `/market`

Component: `apps/web/components/skills-market.tsx`.

Browses community skill repos ranked by GitHub star count (`GET /api/market`)
and installs one repo as one skill into the personal store
(`POST /api/market/install`, then a normal sync). Backed by
`packages/core/src/market/` — it queries several agent-skill GitHub topics in
parallel, dedupes, sorts the union by stars (GitHub's `OR` operator cannot
combine `topic:` qualifiers), caps the list at 150, and paginates it in memory
(30 per page, up to 5 pages). Install prefers a root `SKILL.md` or the only
`SKILL.md` in the tree, rejects multi-skill collections and `SKILL.md` files
without usable YAML frontmatter (`name` required) with a clear message, and
enforces realpath containment for the selected file and sibling resources before
copying. Install also records source provenance and a bundle fingerprint in
`.plexus.json` while leaving `SKILL.md` frontmatter untouched; the commit SHA
is resolved best-effort. Update checks and safe updates are exposed through
core, `/api/skills/updates`, `plexus skills ...`, and the Skills page update
panel (see 4.9 and 6).

### Mirror `/mirror`

Component: `apps/web/components/mirror-panel.tsx`.

Single source agent, multiple target agents. The panel calls `/api/spread`
for each target preview and apply. Target badges show how the target will be
written: `partial-write` for Claude/Codex/Gemini/Qwen, `symlink` for
Cursor/Droid.

### Backups `/backups`

Component: `apps/web/components/backups-panel.tsx`.

Lists `listBackups()` and posts to `/api/backups/[id]/restore` after a
destructive confirmation.

### Debug `/debug`

Component: `apps/web/components/debug-panel.tsx`.

Shows copyable metadata-only diagnostics. Keep it free of file contents.

### Team `/team`

Component: `apps/web/components/team-panel.tsx`.

Wired to clone/pull/status, but still labeled 1.1 beta. PR proposals and
conflict handling are manual.

### Settings `/settings`

Components:

- `SettingsPanel`: enabled agents, sync strategy, local-only pledge
- `CustomAgentsPanel`: Agent Catalog and custom agent lite registry

---

## 7. Desktop Shell

`apps/desktop` is a **Tauri 2** shell (Rust + system WebView) around the existing
dashboard. It does **not** reimplement skills, market, sync, rules, or any
store/API logic: it starts (or reuses) the Next.js standalone dashboard server
and loads the existing UI from `http://127.0.0.1:<port>`. The canonical store
remains `~/.config/plexus/`; the desktop server log is
`~/.config/plexus/desktop/server.log` (override with `PLEXUS_DESKTOP_LOG_DIR`).

End users need **no system Node**: the app bundles Node 20.19.6 as a Tauri
sidecar and the dashboard as Next.js `output: "standalone"`. It no longer
depends on the `plexus` CLI (the CLI remains the npm-installed way to run the
dashboard/server). The desktop executable is `plexus-desktop`; the npm CLI is
`plexus`.

### Files

Rust shell (`apps/desktop/src-tauri/`):

- `src/main.rs` / `src/lib.rs`: entrypoint and Tauri plugin/metrics setup.
- `src/app.rs`: programmatic window, hide-on-close, tray/menu wiring,
  single-instance focus, quit cleanup, startup/error transitions.
- `src/server.rs`: owns at most one desktop-managed Node server; spawns the
  sidecar, captures logs, waits for readiness, terminates the process tree, and
  leaves a reused external server running.
- `src/shell_path.rs`: resolves the user's interactive login-shell `PATH` for
  Finder-launched apps and passes the merged `PATH` to the owned Node sidecar,
  so CLI-installed agents are detected. Windows keeps the inherited `PATH`.
- `src/probe.rs`: loopback port scan (`7777` + next 19, or a preferred port) and
  Plexus detection (dashboard marker/title, favicon fallback).
- `src/config.rs`: env/arg resolution, paths, launch environment, log dir.
- `src/navigation.rs`: same-origin navigation allowed; other http(s)/mailto
  links open in the system browser; unsafe schemes/malformed URLs denied.
- `src/tray.rs`: tray routes (`/`, `/skills`, `/market`, `/rules`, `/mcp`) and
  menu labels; macOS template icon vs color Windows/Linux icon. macOS also gets
  `Check for Updates…`, which calls Sparkle's `check_for_updates`.
- `tauri.conf.json`: product/identity, `version: "../package.json"`, embedded
  `ui/` loading page, `bundle.resources` target `plexus`, `externalBin`
  `binaries/node`, macOS ad-hoc `signingIdentity: "-"`, `Sparkle.framework`
  bundled, minimum macOS `12.0`.
- `src/sparkle.ts`: pinned Sparkle 2.11.1 download/checksum/cache; stages
  `Sparkle.framework` and tools; renders the gitignored Info.plist with
  `SUFeedURL` (`appcast-<arch>.xml`), `SUPublicEDKey`, manual-only automatic
  settings, `SUVerifyUpdateBeforeExtraction`, and `SURequireSignedFeed`;
  validates signed archives and signed appcasts.
- `scripts/appcast.mjs`: per-architecture `generate_appcast` + feed signing run
  with the `SPARKLE_PRIVATE_KEY` EdDSA seed on stdin; writes the stable
  `appcast-<arch>.xml` companion to `Plexus-<version>-mac-<arch>.zip`.
- `ui/index.html`: self-contained loading/error page (no JS Tauri bundle).
- `icons/`: app icons and tray template/color icons (canonical; `assets/` and
  `build/` are legacy Electron icon sources).
- `capabilities/default.json`, `build.rs`, `entitlements.plist`, `Cargo.toml`, `Cargo.lock`.

Node-side tooling (`apps/desktop/src/`, `scripts/`, `test/`):

- `src/targets.ts`: platform/arch → Rust target triple + validation.
- `src/node.ts`: Node dist mapping + download/cache/extract for the 20.19.6 sidecar.
- `src/staging.ts`: copy Next standalone tree, overlay static/public, prune
  `sharp`/`@img`, validate required files.
- `src/packaging.ts`: validate Tauri binary/resources/version contract and build
  `tauri build --target <triple> --bundles ...` args.
- `src/artifacts.ts`: find Tauri outputs, zip macOS `.app` with `ditto`, copy to
  `apps/desktop/release/` with stable release names.
- `src/dev.ts` / `src/fs-utils.ts`: dev env + shared helpers.
- `scripts/stage.mjs`: stage runtime + sidecar, plus Sparkle on macOS.
- `scripts/dev.mjs`: build, stage, export env overrides, run `tauri dev`.
- `scripts/package.mjs`: build → stage → validate → Tauri build → collect.
  macOS package builds require `SPARKLE_PRIVATE_KEY` (or a public-key-only local
  build) and generate `src-tauri/Info.plist`.
- `test/`: Vitest for targets, Node download/extract, staging, packaging args,
  artifact planning/collection, Sparkle, dev env; 100+ tests.

### Server And Window Lifecycle

- **Preferred port:** `PLEXUS_PORT` / `--port`, default `7777`; the shell scans
  up to 20 ports. A reachable Plexus dashboard is reused; otherwise the first
  free port starts the bundled standalone server. If the window is full, an
  OS-assigned port is used.
- **Sidecar resolution:** packaged builds use the `externalBin` Node next to the
  executable (`node` / `node.exe`); `PLEXUS_DESKTOP_NODE_BIN` overrides. Runtime
  resolves to `<resource_dir>/plexus`; `PLEXUS_DESKTOP_RUNTIME_DIR` overrides.
- **Server launch:** `node <runtime>/apps/web/server.js` with
  `HOSTNAME=127.0.0.1`, `PORT=<port>`, `NODE_ENV=production`; stdout/stderr go
  to the desktop log file. It starts directly (no CLI/Next subprocess) so quit
  cleanup only needs to stop one Node process. Before spawning an owned server,
  the shell restores the user's interactive login-shell `PATH` (Finder launches
  inherit launchd's minimal `PATH`) and passes the merged value to the sidecar;
  a reused external server is left untouched.
- **Single instance:** `tauri-plugin-single-instance`; a second launch focuses
  and shows the existing window (starting no second server).
- **Tray/menu bar:** `Open Plexus`, `Skills`, `Skill Market`, `Rules`,
  `MCP Servers`, `Quit Plexus`; route entries show/focus and navigate the main
  window. macOS adds `Check for Updates…`, which runs a manual Sparkle check;
  background checks and automatic installation are disabled.
- **Window lifecycle:** closing the window hides it to the tray/menu bar instead
  of quitting. `Quit Plexus`, Cmd+Q, and OS quit stop only the desktop-owned
  Node process; a reused external server is left running.
- **External links:** the navigation policy opens http(s)/mailto links outside
  the app and denies unsafe schemes; internal loopback navigation stays in the
  WebView.
- **Startup failures:** loading transitions to an error page/dialog with the log
  path; any owned child is terminated and the app exits. Tray creation failure
  degrades gracefully on headless hosts.

### Packaging And Release

- Desktop runtime staging target: `apps/desktop/src-tauri/resources/plexus/`
  containing `apps/web/server.js`, `.next/` (with `static/`), `public/`, minimal
  `node_modules/`, and traced `packages/`; `sharp`/`@img` are pruned because the
  dashboard does not use Next image optimization.
- Node sidecar target: `apps/desktop/src-tauri/binaries/node-<triple>`
  (`node-x86_64-pc-windows-msvc.exe` on Windows), downloaded from
  `nodejs.org/dist/v20.19.6` and cached under `apps/desktop/.cache/node/`.
- Tauri copies the resource target to `<resources>/plexus`, the sidecar next to
  the executable, and `Sparkle.framework` into `Contents/Frameworks`. Sparkle's
  pinned release archive is cached under `apps/desktop/.cache/sparkle/2.11.1/`;
  the framework is staged at `src-tauri/Sparkle.framework` and the tools at
  `cache/sparkle/2.11.1/bin/`. `Info.plist` is generated (gitignored) and merged
  by Tauri. `mainBinaryName` is `plexus-desktop`; do **not** rename it back to
  `plexus` while the resource target is `plexus`: tauri-build copies resources
  into `target/<triple>/<profile>/plexus`, which collides with a binary of the
  same name and breaks linking.
- `scripts/package.mjs` builds (`npm run build` unless `--skip-build`), stages,
  validates config/version/binary names, runs Tauri with explicit bundles
  (mac `app,dmg`; win `nsis`; linux `appimage,deb`; `--dir` uses unpacked
  app/binary), and renames versioned Tauri outputs into
  `apps/desktop/release/`. On macOS the release job then runs
  `scripts/appcast.mjs` for the architecture zip. `--dir` is the sandbox-safe
  local smoke path.
- Version sync: `tauri.conf.json` reads `../package.json`; `Cargo.toml` and
  `Cargo.lock` must match and are included in `scripts/version-files.mjs`,
  `bump.mjs`, `release-commit.mjs`, and the npm release preflight. The desktop
  packaging validator fails on any mismatch.
- Signing: Apple Tauri credentials are still not provisioned. The release
  workflow maps optional `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`;
  when absent, macOS uses ad-hoc `signingIdentity: "-"` with
  `hardenedRuntime: true` + `entitlements.plist` (V8/JIT entitlements for Node
  20; without them the sidecar aborts at startup), and Windows is unsigned.
  Sparkle update signing is separate and required for macOS package builds:
  `SPARKLE_PRIVATE_KEY` is the Ed25519 seed secret; the public key is derived
  and embedded in the generated Info.plist. The release workflow generates
  `appcast-<arch>.xml` with the same key. Old Electron `CSC_*` env vars are
  gone. Keep the entitlements when enabling Developer ID signing, and rebuild
  macOS artifacts after changing them.
- Measured locally for v0.0.23 (macOS arm64, ad-hoc): app ~117 MiB uncompressed,
  zip 40.5 MB vs v0.0.22 Electron zip 144.4 MB (~72% smaller). DMG and the other
  platforms are measured from the release matrix; update the table in
  `docs/desktop-release.md` after a release fills those numbers.
- Release automation is unchanged in shape: `publish-npm.yml` is the single
  tag/dispatch entry → verify matrix + browser E2E → four-platform
  `release-desktop.yml` (Rust stable, Node sidecar cache, Tauri Linux deps,
  `npm run dist:desktop`, macOS Sparkle appcast, artifact check) → npm Trusted
  Publishing → `release.yml` release + `SHA256SUMS.txt` + exact 10-asset
  assertion. The macOS legs require the `SPARKLE_PRIVATE_KEY` repository secret.
- CI adds a required Linux `desktop` job: Tauri Linux deps, Rust stable,
  `npm run dist:desktop -- --linux --x64`, `cargo test`, and a Linux artifact
  set check. Sparkle is target-gated to macOS, so this job needs no Sparkle key.
  The verify matrix remains Node/TS only; browser E2E is web-only.
- Full build/signing/smoke documentation: `docs/desktop-release.md`.

### Launch Environment

- `PLEXUS_PORT` / `--port <port>`: preferred dashboard port (default `7777`).
- `PLEXUS_DESKTOP_RUNTIME_DIR`: override the staged runtime directory (dev uses
  `apps/desktop/src-tauri/resources/plexus`).
- `PLEXUS_DESKTOP_NODE_BIN`: override the Node executable (dev uses the staged
  sidecar path).
- `PLEXUS_DESKTOP_LOG_DIR`: override the desktop log directory (default
  `~/.config/plexus/desktop`).
- `PLEXUS_NODE_BIN` / `PLEXUS_CLI_BIN` / `PLEXUS_WEB_DIR` are for the CLI/npm
  server, not the desktop shell.

Commands from the repo root:

```text
npm run dev:desktop    # build + stage + tauri dev (production standalone dashboard)
npm run build:desktop  # tsc for the Node-side desktop tooling
npm run stage:desktop  # stage runtime + Node sidecar + macOS Sparkle framework
npm run test:desktop   # vitest for staging/packaging/targets/node/artifacts/Sparkle
npm run test:desktop:rust  # cargo test for the Tauri shell (stage runtime first)
npm run dist:desktop   # build + stage + package (current platform/arch)
npm run dist:desktop -- --mac --arm64           # macOS arm64 dmg + zip
npm run dist:desktop -- --mac --x64             # macOS x64 dmg + zip
npm run dist:desktop -- --win --x64             # Windows NSIS
npm run dist:desktop -- --linux --x64           # Linux AppImage + deb
npm run dist:desktop -- --mac --arm64 --dir     # unpacked app for smoke tests
```

The Electron Playwright smoke (`e2e/desktop/electron-smoke.spec.ts`,
`npm run test:e2e:desktop`) was removed with Electron. Desktop coverage is now
the Rust unit tests, the Vitest staging/packaging suites, the Linux CI build, and
the manual checklist in `docs/desktop-release.md`; packaged launch smoke across
all four targets and native tray automation remain manual/future work.

## 8. CLI And Scripts

### CLI

Source: `packages/cli/src/bin.ts`.

Commands:

```text
plexus
plexus start [port] [-p <port>] [--dev|--prod] [--host <host>]
plexus detect
plexus join <git-url>
plexus pull
plexus sync [--prefer <agent>]
plexus skills check [id] [--json]
plexus skills update <id> [--force]
plexus skills update --all [--force]
plexus status
plexus help
```

`plexus skills ...` lives in `packages/cli/src/skills.ts` (tested in
`packages/cli/test/skills.test.ts`). `skills check` exits `1` only when a check
fails (updates being available is still exit `0`); `skills update` exits `1`
when refused or failing. `--json` prints the raw core result.

`plexus` / `plexus start` locates `apps/web`, resolves the Next.js CLI from
that directory, and runs it with the current Node binary:

- `next start` if `.next/` exists (or `--prod` is passed)
- otherwise `next dev` (`--dev` forces this even when `.next/` exists)

It deliberately does not spawn `npm`: on Windows `npm` is an `npm.cmd` shim
that `spawn()` cannot execute (issue #9 ENOENT). Keep it that way. Both a
positional port (`plexus start 7778`) and `-p <port>` are honored.
`--host <host>` / `-H <host>` is forwarded to Next as `-H`; the desktop shell
uses `--host 127.0.0.1` so its server stays loopback-only. `PLEXUS_WEB_DIR`
overrides the web directory lookup (useful for the desktop shell and packaged
builds).

Signals are forwarded to the Next child (`SIGINT`/`SIGTERM`), and the CLI waits
for Next to exit before exiting itself so parent process-group cleanup sees the
whole tree disappear.

The bootstrap logic is unit-tested in `packages/cli/test/start.test.ts`,
`packages/cli/test/bin-start.test.ts`, and
`packages/cli/test/bin-start-flags.test.ts` (`npm run test:cli`, part of
`npm run verify`). The tests pin the issue #9 regressions (the spawn command
must be `process.execPath`, never `npm`; positional ports must be honored) plus
the desktop-facing `--dev`/`--host` flags and signal forwarding.

This is convenient for the monorepo and `npm link`. `apps/web/next.config.mjs`
now uses `output: "standalone"`: the Tauri desktop stages that runtime directly
(see section 7), while the CLI still runs `next start`/`next dev` and its npm
tarball stays unchanged. A fully packaged zero-install `npx plexus` distribution
is still a release-hardening item.

### Important Scripts

Root `package.json`:

```text
npm run dev          # web dev server on :7777
npm run dev:desktop  # build + stage + tauri dev (production standalone dashboard)
npm run build        # build core + web (standalone) + cli + desktop helper TS
npm run build:core
npm run build:cli
npm run build:desktop
npm run stage:desktop # stage runtime + Node 20.19.6 sidecar + macOS Sparkle framework
npm run dist:desktop # build + stage + Tauri package (current OS/arch)
npm run typecheck
npm run test
npm run test:core
npm run test:cli
npm run test:web    # web vitest: view-model + /api/skills/updates route
npm run test:desktop # desktop Vitest: staging/node/targets/packaging/artifacts/Sparkle
npm run test:desktop:rust # Rust shell tests (cargo test; stage runtime first)
npm run test:scripts
npm run test:e2e    # Playwright browser E2E (built artifacts + Chromium)
npm run test:e2e:web
npm run test:all    # verify + E2E
npm run check        # biome check
npm run verify       # biome + core/cli/web/desktop/script tests + all builds
npm run bump:patch
npm run release:patch
npm run ship -- "<subject>"
```

Web tests (`npm run test:web`) cover the Skills update view-model
(`apps/web/test/skill-updates.test.ts`) and the `/api/skills/updates` route
(`apps/web/test/skills-updates-route.test.ts`); they are part of
`npm run verify`.

Browser E2E is deliberately **not** part of `npm run verify`:
`scripts/release-npm.mjs` runs `verify` inside the npm publish job without
Chromium; E2E runs as a separate required gate in CI and the release pipeline
instead. E2E runs against production build output (`npm run build`) and needs
Playwright's Chromium:

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"
npm run build
npx playwright install chromium    # Linux CI: npx playwright install --with-deps chromium
npm run test:e2e                   # web project, workers=1
```

- The web E2E (`e2e/web/skills-update.spec.ts`) starts `next start` on an
  ephemeral loopback port with a temporary `HOME`/`USERPROFILE` and intercepts
  only `/api/skills/updates`, so no test touches real Plexus state, real agent
  config, or GitHub. The same spec covers MCP agent overrides and delete using
  the real temp-store APIs.
- The Electron Playwright project (`e2e/desktop/electron-smoke.spec.ts`,
  `npm run test:e2e:desktop`) was removed with Electron. Desktop shell coverage
  is the Rust unit tests (`npm run test:desktop:rust`), the staging/packaging
  Vitest suites (`npm run test:desktop`), the Linux CI Tauri build, and the manual
  checklist in `docs/desktop-release.md`.
- Helpers fail with a build hint when `apps/web/.next` or `packages/*/dist` are
  missing. `npm run test:all` runs `verify` (which builds) and then `test:e2e`.
- CI wiring (`.github/workflows/ci.yml`): the `verify` matrix runs the full
  `npm run verify` + `npm run typecheck` on Ubuntu 20.19.6/20.x/22.x and macOS
  20.x/22.x (required) plus Windows 22.x (advisory). A separate required `e2e`
  job on `ubuntu-24.04` installs Chromium + deps, builds, and runs
  `npm run test:e2e`; macOS/Windows E2E jobs are advisory. A required `desktop`
  job on `ubuntu-24.04` installs Rust stable + Tauri Linux deps, runs
  `npm run dist:desktop -- --linux --x64`, `cargo test`, and the Linux artifact
  check. The release-asset guards and workflow topology are covered by
  `npm run test:scripts` (`scripts/release-assets.test.mjs`,
  `scripts/workflows.test.mjs`).

`scripts/ship.mjs` is the one-shot release path:

1. verify
2. patch bump
3. stage all changes
4. commit with co-author trailer
5. tag `vX.Y.Z`
6. push branch and tag

Do not run `ship` casually when the worktree contains user changes that should
not be included.

Version syncing lives in `scripts/version-files.mjs`: it lists the versioned
manifests (including `apps/desktop/package.json`), internal exact pins
(`apps/web → core`, `packages/cli → core` + `web`), and the Tauri Cargo files
(`apps/desktop/src-tauri/Cargo.toml` + `Cargo.lock`). `apps/desktop` no longer
depends on the CLI. `scripts/bump.mjs` updates manifests, pins, both lockfile
trees, and Cargo versions; `scripts/release-commit.mjs` commits the same file
list; `scripts/release-npm.mjs` preflights versions, pins, and the Cargo version.
`node scripts/bump.mjs --dry` prints the plan without writing.

Desktop release steps (see `docs/desktop-release.md`):

1. `npm run dist:desktop -- --<platform> --<arch>...` builds the standalone web
   runtime, stages Node 20.19.6 + runtime into `src-tauri`, runs Tauri with
   explicit bundles, and collects artifacts into `apps/desktop/release/`. On
   macOS this requires `SPARKLE_PRIVATE_KEY` and the release job also runs
   `scripts/appcast.mjs` to add `appcast-<arch>.xml`.
2. Push a `vX.Y.Z` tag (or run `workflow_dispatch` on `publish-npm.yml` with an
   existing tag). `.github/workflows/publish-npm.yml` is the single release
   orchestrator: resolve tag → verify matrix + required browser E2E →
   4-platform Tauri artifacts (`release-desktop.yml`, Rust stable + Node sidecar
   cache + Tauri Linux deps) → npm publish (Trusted Publishing) → GitHub Release
   + `SHA256SUMS.txt` + asset assertions (`release.yml`).
3. Apple signing credentials are still optional/unprovisioned: when the
   `APPLE_*` secrets are absent macOS is ad-hoc (`signingIdentity: "-"`) and
   Windows is unsigned. Old Electron-builder `CSC_*` secrets are no longer read.
   Sparkle's `SPARKLE_PRIVATE_KEY` is required for macOS packaging and appcast
   generation; it is not needed by verify, E2E, or the Linux CI desktop job.

### CI/CD Quality Gates

- `.github/workflows/ci.yml` runs on PRs and pushes to `master`:
  - `verify` matrix calls reusable `_verify.yml` on Ubuntu 20.19.6 / 20.x / 22.x
    and macOS 20.x / 22.x (required) plus Windows 22.x (advisory). Each leg runs
    `npm run verify` followed by `npm run typecheck`; verify builds the Next
    standalone output and desktop helper TypeScript but does not compile Tauri.
  - `e2e` calls reusable `_e2e.yml` on `ubuntu-24.04` (required): builds the
    workspaces, installs Chromium + deps, runs `npm run test:e2e` (web), and
    uploads traces on failure.
  - `desktop` runs on `ubuntu-24.04` (required): Rust stable + Tauri Linux
    system dependencies, `npm run dist:desktop -- --linux --x64`, `cargo test`,
    and the Linux artifact-set check.
  - `e2e-advisory` runs the same browser E2E workflow on macOS/Windows with
    `advisory: true`; hosted-runner browser quirks stay visible without becoming
    required gates.
  - Windows hardening: `.gitattributes` forces LF checkout (`* text=auto eol=lf`;
    binary assets are unset) so Biome does not report hundreds of CRLF
    diagnostics on Windows checkouts. Windows build/test/package steps also set
    `USERPROFILE` and `HOME` to a clean `$RUNNER_TEMP/plexus-home`; otherwise
    Next's build glob fails with EPERM on the default profile's
    `Application Data` junction. This isolation lives in `_verify.yml`,
    `_e2e.yml`, and the Windows matrix leg of `release-desktop.yml`. Windows
    verify/E2E jobs remain advisory until CI proves them reliable; Windows
    desktop packaging is built in the release matrix.
- Reusable workflows are `_verify.yml`, `_e2e.yml`, `release-desktop.yml`, and
  `release.yml`. `continue-on-error` is applied inside the reusable verify/E2E
  jobs (`inputs.advisory`) because GitHub Actions does not allow it on a caller
  job that uses `uses:`.
- **npm Trusted Publishing constraint:** npm is configured for workflow filename
  `.github/workflows/publish-npm.yml` (issue #1). npm validates the entry/calling
  workflow filename, so `publish-npm.yml` must stay the tag/manual-dispatch entry
  that runs the global `npm run release:npm` job. Do not rename it, do not move
  npm publish into a `workflow_call` helper invoked from `release.yml`, and do
  not add tag triggers to `release.yml` or `release-desktop.yml` (duplicate tag
  runs would race and could publish twice). `release.yml` and
  `release-desktop.yml` are `workflow_call`-only helpers called from
  `publish-npm.yml`.
- Release publishing is gated on `verify`, `e2e`, and desktop artifact success;
  the `npm` job runs only after the desktop matrix, and `github-release` only
  after npm. Concurrency is a single `release-<tag>` group with
  `cancel-in-progress: false`, and re-dispatch is idempotent (npm skips an
  already published version; release uploads use `--clobber`).
- `publish-npm.yml` runs `node scripts/bump.mjs <version>` before `npm ci` on
  the tag (and overlays `release-npm*.mjs` + `version-files.mjs` from the
  default branch on manual dispatch). The publish job uses Node 24.x.
- `scripts/release-assets.mjs` owns the expected 9-file desktop/update set,
  generated + verified `SHA256SUMS.txt`, per-platform artifact checks, and the
  exact 10-asset Release check; its logic and the workflow topology are tested
  by `scripts/release-assets.test.mjs` and `scripts/workflows.test.mjs`.
  The macOS per-platform set includes `appcast-<arch>.xml` generated after
  packaging; the release job then signs and uploads it with the zip.

---

## 9. Development Rules

### Communication

- Talk to the user in Chinese.
- Code, identifiers, commit messages, PR titles, and this technical file stay
  in English unless asked otherwise.
- Before implementation, state assumptions and success criteria when the task
  is non-trivial.

### Editing

- Keep changes surgical.
- Do not clean up unrelated code.
- Preserve user changes in the working tree.
- Never use destructive git commands such as `git reset --hard` or
  `git checkout -- <file>` unless the user explicitly asks.
- Use `rg` for search.
- Use `apply_patch` for manual file edits.

### Git

- Default branch is `master`.
- Business-logic commits should bump patch versions across all workspace
  packages.
- After making requested changes, run the relevant validation, stage only the
  intended files, and create a commit without waiting for a separate prompt.
- If the work was done in a separate git worktree or feature branch, merge it
  back into `master` after validation unless the user explicitly asks to keep it
  separate.
- Never push without a successful build.
- Commit messages are short English subjects with this trailer:

```text
Co-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>
```

### Node Version

Supported Node versions are `^20.19.0 || >=22.12.0` (root `engines.node`; Vite 8
requires this floor). `.nvmrc` pins Node `20.19.6`; Node 20.17 is too old (it
fails loading the web Vitest config) and must not be used. Node 22.12+ and
Node 24 also work; local validation used Node 22.23.2
(`export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"`), and the npm
publish job uses Node 24 for Trusted Publishing (Node >= 22.14, npm >= 11.5.1).
Node 22 is not required locally — Node 20.19.6 from `.nvmrc` is the supported
default.

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.6/bin:$PATH"
```

### Dev Server

Port `7777` is reserved for Plexus.

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.6/bin:$PATH"
cd /path/to/Plexus
lsof -ti:7777
npm run dev
```

If a stale Next.js process is occupying `7777`, kill only that stale process
after confirming it is Plexus-related.

---

## 10. Validation Checklist

For code or behavior changes, run:

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.6/bin:$PATH"
cd /path/to/Plexus
npm run build --workspace=plexus-agent-config-core
npm run build --workspace=plexus-agent-config-web
```

For broader changes, prefer:

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.6/bin:$PATH"
cd /path/to/Plexus
npm run verify
```

Web changes can run the web tests alone; they are also included in
`npm run verify`:

```bash
npm run test:web
```

Sanity-test a running dev server:

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:7777/
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:7777/backups
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:7777/api/backups
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:7777/debug
```

For desktop shell changes, run the focused Node + Rust tests, a Tauri build,
and a manual smoke:

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"
cd /path/to/Plexus
npm run test:desktop             # staging/packaging/targets/node/artifacts/Sparkle
npm run stage:desktop            # stage runtime + Node sidecar + Sparkle on macOS
CARGO_HOME=/tmp/plexus-cargo-home npm run test:desktop:rust
SPARKLE_PRIVATE_KEY="$(cat /secure/sparkle_private_key.txt)" \
  npm run dist:desktop -- --mac --arm64 --dir   # use --dir in sandbox
```

Manual desktop smoke: the dashboard opens in a native Tauri window; the
tray/menu bar lists the routes; closing the window keeps the app in the tray; a
second launch focuses the existing instance instead of starting a second server;
`Quit Plexus` stops the owned Node server and releases its port. When a Plexus
server is already running on the preferred port, the shell should reuse it;
quitting the desktop app must leave that external server running. On macOS,
verify **Check for Updates…** opens Sparkle's native UI, the app embeds
`Sparkle.framework` + generated Info.plist values, and a prior signed build can
download/verify/install/relaunch without orphaning the Node server. Run with a
temp `HOME`/`USERPROFILE` and inspect `~/.config/plexus/desktop/server.log`.

Browser-level Skills update flow (separate from `verify`):

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH"
cd /path/to/Plexus
npm run verify              # biome + all unit suites + all builds
npx playwright install chromium
npm run test:e2e            # web project (Skills updates + MCP overrides)
```

The E2E harness uses temporary HOME directories and ephemeral loopback ports,
never port 7777; it intercepts `/api/skills/updates` in the web flow, so no test
calls live GitHub.

Workflow YAML can be checked with any YAML parser or `actionlint` (not a repo
dependency); the release-asset guards and workflow topology are covered by
`npm run test:scripts` (`scripts/release-assets.test.mjs`,
`scripts/workflows.test.mjs`).

For desktop packaging changes, also run the unit tests and an unsigned local
package smoke:

```bash
npm run test:desktop
npm run test:scripts
# Sandbox-safe unpacked build; DMGs need a host where hdiutil is allowed.
# macOS packaging requires SPARKLE_PRIVATE_KEY (or SPARKLE_PUBLIC_ED_KEY for UI-only).
npm run dist:desktop -- --mac --arm64 --dir
# Verify the app is self-contained (minimal PATH, bundled Node sidecar):
#   <app>/Contents/MacOS/plexus-desktop  (launch; resources live in Contents/Resources/plexus)
```

The full per-OS tray/window/dashboard checklist and Tauri signing notes live in
`docs/desktop-release.md`.

After sync-related changes, also verify no inline backup residue:

```bash
ls ~/.claude/skills | grep plexus-backup || echo "(clean)"
ls ~/.cursor        | grep plexus-backup || echo "(clean)"
ls ~/.factory       | grep plexus-backup || echo "(clean)"
```

For doc-only changes to `CLAUDE.md` or `AGENTS.md`, at minimum run:

```bash
git diff --check -- CLAUDE.md AGENTS.md
```

---

## 11. Known Limitations And Roadmap

### Suggested Next Session Plan

Use this order unless the user asks for a different priority:

1. **Stabilize safety invariants.**
   - Fix `packages/core/src/spread/index.ts` so Mirror/Spread snapshots before
     writing target native files.
   - Add or update a core test that proves a Mirror apply creates a backup.
   - Verify: `npm run test:core` and core/web builds.
2. **Tighten agent file edit safety.**
   - Restrict `apps/web/app/api/agent/[id]/file/route.ts` to known native
     agent roots and expected instruction/MCP/skill files, or explicitly
     document and test any broader allowance.
   - Keep `~/.ssh`, `~/.aws`, and other sensitive roots blocked.
3. **Resolve the Next dev type-file churn.**
   - Running `next dev` flips `apps/web/next-env.d.ts` to
     `.next/dev/types/routes.d.ts`, while build wants `.next/types/routes.d.ts`.
   - Decide whether to ignore the file, generate it in a stable way, or adjust
     the Next config so dev/build stop dirtying the worktree.
4. **Make conflict handling understandable.**
   - Add a real divergent/conflict preview for MCP and skill entries when the
     same ID has different native definitions.
   - Give users two actions: promote native to store, or push store to native.
5. **Harden public `npx plexus` distribution.**
   - Decide whether to package `apps/web` as standalone output or keep the
     monorepo-aware CLI path.
   - Test from a clean temp directory with `npm pack` / `npx`.
6. **Finish team mode.**
   - Add leave/switch team.
   - Add a PR/proposal workflow for team config updates.
   - Show team/personal conflict state clearly before pull/apply.
7. **Expand custom agents from registry to sync targets.**
   - Start with rules projection for custom agents because they already store
     instruction file paths.
   - Only add MCP/skills custom adapters once there is a clear per-agent file
     contract.

Current limitations:

- Effective view does not compute real `divergent` diffs.
- Mirror / spread target sync currently bypasses the backup snapshot path.
- Running `next dev` can dirty `apps/web/next-env.d.ts`.
- Team subscription can clone/pull/status, but PR proposal and conflict
  workflows are manual.
- Custom agents are instruction-file registry records only.
- Skill update statuses and one-click updates are covered at the view-model,
  API-route, and browser (Playwright) layers. Browser E2E runs in CI and the
  release gate as a separate job, so `npm run verify` alone still does not run
  those flows.
- Skill updates cover single-skill tracked repos through the recorded
  `SKILL.md` path; multi-skill repos and untracked skills are not updated.
- Rules apply covers built-in agents only; custom agent rules projection is not
  wired yet.
- Project-scoped MCP files are not managed.
- Secrets are plaintext in the local store.
- Packaged `npx plexus` distribution is not fully hardened.
- Windows is best-effort: the Windows verify and E2E CI jobs are advisory, and
  packaged Windows builds are not manually verified yet. Windows jobs check out
  LF (`.gitattributes`) and isolate `USERPROFILE`/`HOME` for build/test/package
  steps, but remain advisory until CI proves them stable. Windows Tauri builds
  are produced by the release matrix and need WebView2 at runtime.
- Apple Tauri signing/notarization credentials are still not provisioned: macOS
  is ad-hoc (`signingIdentity: "-"`) and Windows unsigned when the optional
  `APPLE_*` secrets are absent. The release workflow maps those secrets, but
  Gatekeeper acceptance, notarization/stapling, Authenticode chain/SmartScreen,
  and installer UX still require real credentials and/or hardware. Sparkle
  update signing (`SPARKLE_PRIVATE_KEY`) is required for macOS releases and is
  independent of Apple code signing.
- Tauri desktop coverage is Rust unit tests (shell/probe/config/navigation/tray/
  server), Vitest staging/packaging/Sparkle tests, the Linux `desktop` CI
  build, and the manual checklist in `docs/desktop-release.md`. Rust tests on
  macOS need `npm run stage:desktop` first so the Sparkle framework exists; the
  build script adds a debug-only rpath for Cargo's test binaries. Packaged launch/tray automation
  on macOS/Windows/Linux and a WebDriver/launch smoke are future work; Linux
  tray creation degrades gracefully when no tray/AppIndicator host exists.
- Browser E2E requires a prior `npm run build` plus Playwright's Chromium
  download; it is intentionally kept out of `npm run verify` and runs as a
  separate required CI/release job (macOS/Windows E2E jobs are advisory).
- Node support is `^20.19.0 || >=22.12.0` (Vite 8); `.nvmrc` pins `20.19.6`.
  Node 20.17 is unsupported. CI tests Node 20.19.6/20.x/22.x; local validation
  used Node 22.23.2.
- The desktop shell has no compact menu bar panel or launch-at-login. macOS has
  manual Sparkle update checks (`Check for Updates…`); background auto-checks
  and auto-install are intentionally disabled. Windows update support is TBD
  (WinSparkle vs the official Tauri updater); Linux desktop updates remain
  manual.
- Release automation is a single orchestrator (`publish-npm.yml`), gated on
  verify + browser E2E + desktop Tauri builds, with `SHA256SUMS.txt` and release
  asset assertions. Recovery re-dispatch rebuilds the full pipeline and targets
  tags that include the desktop/release pipeline (v0.0.20+); pre-#20 tags cannot
  be rebuilt through the orchestrator because they predate the desktop workflow.
  `publish-npm.yml` cannot be renamed without reconfiguring npm Trusted
  Publishing.
- macOS DMG creation needs a host where `hdiutil` can create disk images; use
  `--dir` in restricted sandboxes. Tauri shell builds also need Rust 1.85+ and
  platform system dependencies (WebKitGTK on Linux, MSVC/WebView2 on Windows);
  `npm run verify` alone does not compile the Rust crate, so CI's `desktop` job
  and the release matrix are the compile gate.

Recently important fixes that must not regress:

- Claude Code path is `~/.claude.json`, not a Claude Desktop path.
- Symlink-safe removal must use `lstat` first.
- Collisions go to `backups/_collisions/`, not inline `.plexus-backup-*`
  files.
- Legacy residue cleanup hides/quarantines old `.plexus-backup-*` entries.
- Instruction file edits snapshot with `snapshotSingleFile()`.
- Debug snapshots must not include file contents.
- Desktop window close hides to the tray instead of quitting; Quit stops only
  the Node server the desktop owns (one process, started directly from
  `apps/web/server.js`) and leaves a reused external server running.
- Desktop reuses an existing Plexus server when one is running and starts at
  most one app-level server; the bundled Node server binds `127.0.0.1` only.
- The desktop runtime lives at `<resources>/plexus` and the Node sidecar next to
  the executable (`plexus-desktop`); packaged builds never require system Node.
  The Tauri binary must not be named `plexus` while the resource target is
  `plexus` (tauri-build target-dir collision).
- Tauri builds run production output only; CI/local builds without signing
  secrets must stay buildable (ad-hoc macOS signing, unsigned Windows).
- `scripts/version-files.mjs` must include every workspace manifest, internal
  pin, and the Tauri Cargo files; `version-files.test.mjs` discovers workspaces
  from the root `package.json` and fails when one is missing (this caught
  `apps/desktop`).
- `plexus skills update` reports the backup path and per-agent results for
  post-write `sync-failed` outcomes (both single and update-all).
- `/api/skills/updates` rejects malformed/non-object JSON bodies with `400`
  before touching core.
- Tray creation failure degrades to no tray icon instead of aborting desktop
  startup (headless/CI portability).
- `publish-npm.yml` must remain the only tag/dispatch release entry and the
  workflow that invokes npm publish: npm Trusted Publishing is pinned to that
  filename. Do not rename it or re-add tag triggers to `release.yml` /
  `release-desktop.yml`.
- The release timestamp guard (`scripts/verify-release.mjs`) must run before
  uploading assets; it can delete/recreate a backdated release and would drop
  attached assets.
- CI must keep browser E2E out of `npm run verify` (the npm publish job runs
  verify without Chromium) and run the E2E gate separately.
- Node 20.17 fails web Vitest config loading; `.nvmrc` (20.19.6) and root
  `engines.node` (`^20.19.0 || >=22.12.0`) are the supported floor (Vite 8).
- Tauri signing credentials are not configured: macOS stays ad-hoc
  (`signingIdentity: "-"`), Windows stays unsigned, and verify/E2E/CI jobs must
  not require signing secrets. Do not reintroduce Electron-builder `CSC_*`
  assumptions without wiring Tauri's signing env.
- Windows CI/build must keep LF checkouts (`.gitattributes`) and isolated
  `USERPROFILE`/`HOME` during Next builds/packaging; otherwise Biome reports
  CRLF errors and Next's glob fails with EPERM on the `Application Data` profile
  junction. `_verify.yml`, `_e2e.yml`, and the Windows leg of
  `release-desktop.yml` all apply the isolation.
- `scripts/bundle-npm-deps.mjs` must rewrite bare `plexus-agent-config-core`
  imports in every compiled CLI `dist/*.js` module (not just `bin.js`);
  `release-npm.mjs` inspects all of them. `npm run release:npm:dry` must pass
  before a real release (a bare `skills.js` import broke the tarball smoke).

---

## 12. Quick Reference

| Question | File |
|---|---|
| Known built-in agents and paths | `packages/core/src/store/paths.ts` |
| Store scaffolding | `packages/core/src/store/scaffolding.ts` |
| Config YAML I/O | `packages/core/src/store/config.ts` |
| MCP YAML I/O | `packages/core/src/store/mcp.ts` |
| Skill frontmatter I/O | `packages/core/src/store/skills.ts` |
| Skill sidecar, provenance, bundle fingerprint, staging/swap | `packages/core/src/store/skills.ts` |
| Skill update checks/apply | `packages/core/src/market/update.ts` |
| Skill source download/commit helpers | `packages/core/src/market/source.ts` |
| Rules text I/O | `packages/core/src/store/rules.ts` |
| Team/personal merge | `packages/core/src/store/merge.ts` |
| Custom agents lite store | `packages/core/src/store/custom-agents.ts` |
| Agent detection | `packages/core/src/agents/detect.ts` |
| Agent inspection | `packages/core/src/agents/inspect.ts` |
| JSON MCP adapters | `packages/core/src/agents/adapters/json-mcp.ts` |
| Codex TOML adapter | `packages/core/src/agents/adapters/codex.ts` |
| OpenCode adapter | `packages/core/src/agents/adapters/opencode.ts` |
| Adapter file/link helpers | `packages/core/src/agents/adapters/base.ts` |
| Full sync | `packages/core/src/sync/index.ts` |
| Rules status/apply/import | `packages/core/src/rules/index.ts` |
| Effective MCP/skill tables and toggles | `packages/core/src/effective/index.ts` |
| Import native config | `packages/core/src/import/from-agents.ts` |
| Mirror/spread | `packages/core/src/spread/index.ts` |
| Backups, restore, quarantine, skill-update snapshot | `packages/core/src/backup/index.ts` |
| Team Git subscription | `packages/core/src/team/git.ts` |
| Skills market search/install/update | `packages/core/src/market/` |
| Debug snapshot | `packages/core/src/debug/index.ts` |
| CLI | `packages/cli/src/bin.ts` |
| CLI dashboard bootstrap | `packages/cli/src/start.ts` |
| CLI skill update commands | `packages/cli/src/skills.ts` |
| Tauri shell entry / window+tray lifecycle | `apps/desktop/src-tauri/src/{main,lib,app}.rs` |
| Tauri Node sidecar lifecycle | `apps/desktop/src-tauri/src/server.rs` |
| Tauri port probe / Plexus detection | `apps/desktop/src-tauri/src/probe.rs` |
| Tauri env/config/runtime paths | `apps/desktop/src-tauri/src/config.rs` |
| Tauri tray routes/menu | `apps/desktop/src-tauri/src/tray.rs` |
| Tauri navigation / external-link policy | `apps/desktop/src-tauri/src/navigation.rs` |
| Tauri config (resources/sidecar/signing) | `apps/desktop/src-tauri/tauri.conf.json` |
| Desktop target/Node/staging/packaging helpers | `apps/desktop/src/{targets,node,staging,packaging,artifacts}.ts` |
| Desktop stage/dev/package scripts | `apps/desktop/scripts/{stage,dev,package}.mjs` |
| Desktop icon/tray assets | `apps/desktop/src-tauri/icons/` |
| CI workflows (verify matrix + E2E) | `.github/workflows/ci.yml`, `_verify.yml`, `_e2e.yml` |
| Release orchestrator (npm Trusted Publishing entry) | `.github/workflows/publish-npm.yml` |
| Desktop release build helper | `.github/workflows/release-desktop.yml` |
| GitHub Release + checksums helper | `.github/workflows/release.yml` |
| Release artifact/checksum/asset guard | `scripts/release-assets.mjs` |
| Workflow topology tests | `scripts/workflows.test.mjs` |
| Desktop build/signing/release docs + smoke checklist | `docs/desktop-release.md` |
| Versioned manifests + Cargo versions + internal pins | `scripts/version-files.mjs` |
| Sidebar nav and version badge | `apps/web/components/app-sidebar.tsx` |
| Dashboard | `apps/web/app/page.tsx` |
| Skills market UI | `apps/web/components/skills-market.tsx` |
| Sync/share CTA | `apps/web/components/sync-button.tsx` |
| Agent brand icons | `apps/web/components/agent-icon.tsx` |
| Agent display labels | `apps/web/lib/agent-metadata.ts` |
| Agent catalog presets | `packages/core/src/agents/catalog.ts` |
| Agent file edit API | `apps/web/app/api/agent/[id]/file/route.ts` |
| Rules API | `apps/web/app/api/rules/route.ts` |
| Rules UI | `apps/web/components/rules-panel.tsx` |
| Skill updates API | `apps/web/app/api/skills/updates/route.ts` |
| Skills page UI (compact header, versions, actions, agent overrides, i18n) | `apps/web/components/skills-editor.tsx` |
| MCP page UI (compact header, agent overrides, delete, i18n) | `apps/web/components/mcp-editor.tsx` |
| Skill update view-model (pure merge/planning/result parsing) | `apps/web/lib/skill-updates.ts` |
| Skill update view-model tests | `apps/web/test/skill-updates.test.ts` |
| Skill update API route tests | `apps/web/test/skills-updates-route.test.ts` |
| Skill update core failure/backup tests | `packages/core/test/skill-updates.test.ts`, `packages/core/test/backup-skill-update.test.ts` |
| CLI skill command tests | `packages/cli/test/skills.test.ts`, `packages/cli/test/bin-skills.test.ts` |
| Browser-level Skills update + MCP agent-override E2E | `e2e/web/skills-update.spec.ts` (+ `e2e/web/harness.ts`) |
| Tauri shell tests | `apps/desktop/src-tauri/src/*.rs` (`cargo test`) |
| Desktop staging/packaging tests | `apps/desktop/test/` |
| Playwright config (web project) | `playwright.config.ts` |
| Refactor docs | `docs/refactor/` |

---

*If you change the sync contract, store layout, backup behavior, supported
paths, CLI behavior, or UI routes, update this file in the same change.*
