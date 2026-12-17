# Desktop Release Guide

This guide covers build, signing, release, and smoke-testing the Plexus desktop
app (Electron shell + bundled Plexus CLI + built Next.js dashboard).

## What Ships

The packaged app is self-contained: end users do **not** need Node.js, npm, or
a cloned repository.

- `apps/desktop` is an Electron shell around the existing dashboard. Its
  compiled `dist/` and `package.json` live in the app's `app.asar`.
- The built CLI (`plexus start`), the workspace packages
  (`plexus-agent-config-core`, `plexus-agent-config-web`), and the runtime
  dependency closure are staged under the app's resources directory as
  `<resources>/plexus`.
- At runtime the Electron shell spawns the bundled CLI through Electron's own
  Node runtime (`ELECTRON_RUN_AS_NODE=1`) and loads the dashboard from
  `http://127.0.0.1:<port>`. No system `node` binary is used.
- The canvas of Plexus state is still `~/.config/plexus/`; Electron's Chromium
  profile is kept under `~/.config/plexus/desktop/`.

Release artifacts are named `Plexus-<version>-<platform>-<arch>`:

| Platform | Arch | Artifact |
|---|---|---|
| macOS | arm64 | `Plexus-<version>-mac-arm64.dmg`, `Plexus-<version>-mac-arm64.zip` |
| macOS | x64 | `Plexus-<version>-mac-x64.dmg`, `Plexus-<version>-mac-x64.zip` |
| Windows | x64 | `Plexus-<version>-win-x64-setup.exe` (NSIS installer) |
| Linux | x64 | `Plexus-<version>-linux-x86_64.AppImage`, `Plexus-<version>-linux-amd64.deb` |

## Install And First Launch

Download the artifact for your platform from the GitHub Releases page for the
version you want.

### macOS

1. Open the `.dmg` (or unzip the `.zip`) and copy `Plexus.app` into
   `/Applications`.
2. Launch Plexus. The first launch starts the local dashboard server, opens the
   main window, and adds the Plexus menu-bar icon.
3. Closing the window hides it to the menu bar; use **Quit Plexus** (menu bar
   menu or Cmd+Q) to stop the app and its owned dashboard server.
4. The menu-bar menu opens **Open Plexus**, **Skills**, **Skill Market**,
   **Rules**, and **MCP Servers** directly.

Gatekeeper behavior depends on signing:

- A **signed and notarized** release launches without Gatekeeper warnings.
- An **unsigned/ad-hoc** build (the current state until Apple secrets are
  configured) is not notarized. macOS may show "Plexus is damaged" or
  "cannot be opened because the developer cannot be verified". For local
  testing, remove the quarantine flag:

  ```bash
  xattr -dr com.apple.quarantine /Applications/Plexus.app
  open /Applications/Plexus.app
  ```

  Do not instruct end users to bypass Gatekeeper for public releases; publish a
  signed + notarized build instead.

### Windows

1. Run `Plexus-<version>-win-x64-setup.exe` and complete the NSIS installer
   (per-user install; you can change the destination directory).
2. Launch Plexus from the Start menu or desktop shortcut. The tray icon lists
   the dashboard routes and **Quit Plexus**.
3. Closing the window hides it to the tray; quitting stops the owned server and
   closes the window.

Until Windows signing is configured, the installer is unsigned and
SmartScreen may warn ("Windows protected your PC"). Use **More info → Run
anyway** for testing only.

> **Windows support status:** Plexus core support for Windows is best-effort
> only; macOS/Linux symlink behavior remains the baseline. The desktop
> installer and tray/window lifecycle are built by the release workflow but
> have not been manually verified on Windows in this repository yet. Record
> your result in the smoke checklist below when testing a build.

### Linux

- **AppImage:** `chmod +x Plexus-<version>-linux-x86_64.AppImage` and run it.
- **deb:** `sudo apt install ./Plexus-<version>-linux-amd64.deb`, then launch
  `plexus` (or **Plexus** from the application menu).

The tray icon (color icon on Linux) lists the dashboard routes and
**Quit Plexus**. Closing the window hides it to the tray; **Quit Plexus** stops
the owned server. On desktops without tray/appindicator support, use the
running window; quitting via the OS session/signal still stops the server.

## Local Build

Prerequisites: Node.js `^20.19.0 || >=22.12.0` (`.nvmrc` pins `20.19.6`;
validated with Node 22.23.2), npm, and `npm ci` at the repository root.

```bash
npm ci
npm run dist:desktop                              # current platform + host arch
npm run dist:desktop -- --mac --arm64             # macOS arm64 (dmg + zip)
npm run dist:desktop -- --mac --x64               # macOS x64 (run on an Intel Mac)
npm run dist:desktop -- --win --x64               # Windows x64 NSIS installer
npm run dist:desktop -- --linux --x64             # Linux x64 AppImage + deb
npm run dist:desktop -- --mac --arm64 --dir       # unpacked .app for local smoke
npm run dist:desktop -- --mac zip --arm64         # zip only (skips dmg/hdiutil)
```

`npm run dist:desktop -- <args>` runs:

1. `npm run build` (core, web, CLI, desktop) unless `--skip-build` is passed.
2. `apps/desktop/scripts/package.mjs` stages the self-contained runtime into
   `apps/desktop/.packaging/resources/plexus`.
3. Derives `apps/desktop/.packaging/electron-builder.json` from the environment
   (signing plan + target paths).
4. Runs electron-builder, writing artifacts to `apps/desktop/release/`.

Both `apps/desktop/.packaging/` and `apps/desktop/release/` are gitignored.
Nothing is uploaded or published by the local script (`--publish never`).

Windows note: Next's `npm run build` can fail with
`glob error ... EPERM ... Application Data` when the Windows profile contains
junction points. Point `USERPROFILE` and `HOME` at a clean temp directory for
the build; CI and the Windows release packaging job do this automatically.
`.gitattributes` keeps text checkouts at LF so formatting checks match
Linux/macOS.

Notes:

- The script reuses the Electron version installed by `npm ci`
  (`node_modules/electron/dist`) when the requested target matches the host
  platform/arch and version; otherwise electron-builder downloads the matching
  Electron distribution.
- Build caches use `$HOME` by default. In sandboxed environments (or this
  repo's CI) set writable cache directories:

  ```bash
  ELECTRON_BUILDER_CACHE=/tmp/plexus-electron-builder-cache \
  electron_config_cache=/tmp/plexus-electron-cache \
  npm run dist:desktop -- --mac --arm64
  ```

- Creating macOS `.dmg` images requires a macOS host where `hdiutil` is
  allowed to create disk images. In restricted sandboxes, use `--mac zip` or
  `--dir`; the full release workflow builds both `dmg` and `zip` on GitHub
  macOS runners.
- `--skip-build` reuses existing workspace builds and is useful for iterating
  on packaging or when a previous step already ran `npm run build`.
- Packaged builds run production output only (`next start`). The desktop
  `--dev` flag is ignored when packaged.

### What Gets Staged

`apps/desktop/src/staging.ts` copies:

```text
<packaged resources>/plexus/
├── package.json                 # CLI manifest with "type": "module"
├── dist/                        # compiled CLI (bin.js, start.js, skills.js)
└── node_modules/
    ├── plexus-agent-config-core/  # built core workspace package
    ├── plexus-agent-config-web/   # built dashboard (.next runtime files, public, config)
    └── ...                        # CLI production dependency closure
```

Stage details:

- `.next` ships top-level manifest files plus `server/` and `static/`; the build
  cache, type output, and traces are dropped.
- `.d.ts`, `.map`, and `.tsbuildinfo` files are dropped from the staged runtime.
- Optional `@next/swc-*` native binaries are dropped: the packaged app runs
  prebuilt output via `next start`, and Next's `next-server.js.nft.json` trace
  does not include SWC bindings. This saves ~120 MB per artifact.
- The runtime is placed under `node_modules` so the CLI resolves the web
  package with its normal `plexus-agent-config-web/package.json` lookup and
  compiled imports stay untouched.

## Signing And Notarization

Signing is **conditional on environment variables**. The repository has no
signing secrets configured, so local and CI builds still succeed and produce
ad-hoc signed (macOS) / unsigned (Windows) artifacts.

| Platform | No secrets | Secrets configured |
|---|---|---|
| macOS signing | ad-hoc (`identity: "-"`, no hardened runtime) | Developer ID signing, hardened runtime enabled |
| macOS notarization | skipped | Enabled when signing + Apple credentials are present |
| Windows signing | skipped | Enabled via `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` |

Behavior in detail (`apps/desktop/src/packaging.ts`):

- **macOS signing**
  - `CSC_LINK` or `CSC_NAME` set → real signing. `CSC_LINK` is a base64 `.p12`
    (or path) and `CSC_KEY_PASSWORD` its password; `CSC_NAME` selects a
    Developer ID Application identity already in the login keychain.
  - `CSC_IDENTITY_AUTO_DISCOVERY=true` → use a keychain identity without an
    explicit `CSC_NAME`.
  - `CSC_IDENTITY_AUTO_DISCOVERY=false` → skip signing entirely
    (`identity: null`); the arm64 app will not launch on Apple Silicon.
  - Otherwise → ad-hoc signing (`identity: "-"`, `hardenedRuntime: false`).
    This is not a Developer ID signature and is not notarized, but it lets
    local/CI arm64 builds launch.
- **macOS notarization**
  - Credentials must be complete, either:
    - Apple ID: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`;
    - App Store Connect API key: `APPLE_API_KEY` (path to `.p8`),
      `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`;
    - stored `notarytool` profile: `APPLE_KEYCHAIN_PROFILE` (optional
      `APPLE_KEYCHAIN`).
  - Partial credentials fail the build with a message naming the missing
    variables.
  - Notarization requires macOS signing; credentials without `CSC_LINK` /
    `CSC_NAME` / `CSC_IDENTITY_AUTO_DISCOVERY=true` fail the build instead of
    silently shipping an un-notarized artifact.
  - Signing without notarization logs a warning.
- **Windows signing**
  - `WIN_CSC_LINK` (or `CSC_LINK`) enables signing; `WIN_CSC_KEY_PASSWORD`
    (or `CSC_KEY_PASSWORD`) is the certificate password. The NSIS installer and
    app executable are signed.
  - Azure Trusted Signing is not configured; use a `.pfx` certificate.
  - Password without a certificate logs a warning and keeps signing disabled.

### GitHub Secrets For Releases

Add these in **Settings → Secrets and variables → Actions** to enable signed
releases. Missing secrets keep the build unsigned; partially configured Apple
credentials fail the macOS job on purpose.

| Secret | Used by | Value |
|---|---|---|
| `MAC_CSC_LINK` | macOS | base64-encoded Developer ID Application `.p12` |
| `MAC_CSC_KEY_PASSWORD` | macOS | password for the `.p12` |
| `APPLE_ID` | macOS notarization | Apple ID email for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | macOS notarization | app-specific password for that Apple ID |
| `APPLE_TEAM_ID` | macOS notarization | Apple Developer Team ID |
| `WIN_CSC_LINK` | Windows | base64-encoded code-signing `.pfx` (or path) |
| `WIN_CSC_KEY_PASSWORD` | Windows | password for the `.pfx` |

Prepare the certificates:

```bash
# macOS: export "Developer ID Application" from Keychain Access as .p12, then:
base64 -i DeveloperIDApplication.p12 | pbcopy    # -> MAC_CSC_LINK

# Windows: export the Authenticode code-signing certificate as .pfx, then:
base64 -w 0 codesign.pfx | pbcopy                 # -> WIN_CSC_LINK
```

To run a signed build locally (not in CI):

```bash
export CSC_LINK="$(base64 -i DeveloperIDApplication.p12)"
export CSC_KEY_PASSWORD="…"
export APPLE_ID="…" APPLE_APP_SPECIFIC_PASSWORD="…" APPLE_TEAM_ID="…"
npm run dist:desktop -- --mac --arm64
```

Or sign with a keychain identity and notarize with the same Apple variables:

```bash
export CSC_NAME="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="…" APPLE_APP_SPECIFIC_PASSWORD="…" APPLE_TEAM_ID="…"
npm run dist:desktop -- --mac --arm64
```

For App Store Connect API key notarization locally, set `APPLE_API_KEY`,
`APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` instead of the Apple ID variables.

## Release Workflow

Release automation has one entry point:
`.github/workflows/publish-npm.yml` (display name `release`). It runs on
`vX.Y.Z` tag pushes and on manual `workflow_dispatch` with an existing tag; see
the [npm release notes](./marketing/npm-release.md) for the npm side.

> **Filename is load-bearing.** npm Trusted Publishing for
> `plexus-agent-config` is configured for workflow filename
> `.github/workflows/publish-npm.yml` (issue #1). npm validates the entry/calling
> workflow filename, so this file must stay the tag/dispatch entry that runs the
> npm publish job. Do not rename it, do not move npm publish into a reusable
> `workflow_call` workflow invoked from another entry (for example
> `release.yml`), and do not add tag triggers to `release.yml` or
> `release-desktop.yml`. If a different entry workflow is ever required, update
> the npm Trusted Publisher setting first, then rename the workflow.

Pipeline (all jobs run in one workflow run, so artifacts are shared and there is
a single `release-<tag>` concurrency group with `cancel-in-progress: false`):

1. **resolve** — validates `vX.Y.Z`, fetches tags, and checks that the tag's
   `package.json` version matches the tag.
2. **verify** — reusable `_verify.yml` on Ubuntu Node 20.x/22.x and macOS Node
   22.x: `npm ci`, `npm run verify` (biome + all unit suites + builds), then
   `npm run typecheck`.
3. **e2e** — reusable `_e2e.yml` on `ubuntu-24.04` Node 22.x: builds the
   workspaces, installs Chromium + Xvfb + Electron runtime libraries, and runs
   `xvfb-run -a npm run test:e2e` (Playwright web flow + Electron smoke: routes
   including the mocked `/market` and `/agents/[id]`, hide-to-tray/quit, and the
   second-instance lock). This is a required release gate and stays out of
   `npm run verify`.
4. **desktop** — reusable `release-desktop.yml`, four-platform matrix:
   - `macos-latest` arm64 → `Plexus-<version>-mac-arm64.dmg` + `.zip`
   - `macos-15-intel` x64 → `Plexus-<version>-mac-x64.dmg` + `.zip`
   - `windows-latest` x64 → `Plexus-<version>-win-x64-setup.exe` (NSIS)
   - `ubuntu-latest` x64 → `Plexus-<version>-linux-x86_64.AppImage` + `.deb`

   Each job runs `npm run dist:desktop -- <args>`, asserts its expected
   non-empty artifacts with `scripts/release-assets.mjs check-platform`, and
   uploads a unique `desktop-<name>` workflow artifact. Signing secrets are
   mapped per platform; empty secrets produce ad-hoc/unsigned artifacts. The
   Windows matrix leg points `USERPROFILE`/`HOME` at a clean temp profile before
   packaging so Next's build does not scan the default profile's
   `Application Data` junction (see CI below).
5. **npm** — runs only after verify, e2e, and desktop success. Uses Node 24.x +
   `id-token: write` for Trusted Publishing, syncs versions from the tag
   (`scripts/bump.mjs`), runs `npm ci`, and calls `npm run release:npm`
   (`release-npm.mjs --publish`). The script re-runs browser-free
   `npm run verify`, packs/inspects/smoke-tests the tarball, publishes
   idempotently (skips an already published version), waits for the registry,
   and smoke-installs the published package. On manual dispatch it overlays
   `release-npm*.mjs` + `version-files.mjs` from the default branch.
6. **github-release** — reusable `release.yml`, runs only after npm success:
   - downloads all `desktop-*` artifacts and asserts the exact 7-file set;
   - writes `SHA256SUMS.txt` (sha256sum-compatible, deterministic order) and
     re-computes every hash to verify it;
   - creates or updates the GitHub Release;
   - runs `scripts/verify-release.mjs` **before** attaching assets (a backdated
     release is deleted/recreated by that guard, which would drop assets);
   - uploads all artifacts + `SHA256SUMS.txt` once with
     `gh release upload --clobber`;
   - lists release assets and asserts they are exactly the expected 8 names
     (7 artifacts + `SHA256SUMS.txt`).

`release.yml` and `release-desktop.yml` are `workflow_call`-only helpers; they
have no tag or dispatch triggers of their own.

### CI

`.github/workflows/ci.yml` runs on pull requests to `master` and pushes to
`master`:

- `verify` matrix: Ubuntu 20.19.6 (minimum/`.nvmrc`), Ubuntu 20.x/22.x, and
  macOS 20.x/22.x (required), plus Windows 22.x (advisory). Each leg runs the
  full `npm run verify` followed by `npm run typecheck`, with
  `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (verify never launches Electron).
- `e2e` on `ubuntu-24.04` Node 22.x (required): Chromium + Electron runtime
  libraries, `xvfb-run -a npm run test:e2e`, and Playwright output uploaded on
  failure.
- `e2e-advisory` on macOS/Windows Node 22.x (`advisory: true`); hosted-runner
  GUI/tray quirks stay visible without becoming required gates.
- Windows hardening: `.gitattributes` forces LF checkouts (`* text=auto eol=lf`;
  binary assets are unset) so Biome does not report CRLF diagnostics on Windows.
  Windows build/test/package steps point `USERPROFILE` and `HOME` at a clean
  `$RUNNER_TEMP/plexus-home`; without that, Next's build glob hits EPERM while
  scanning the default profile's `Application Data` junction. The same step is
  applied in `_verify.yml`, `_e2e.yml`, and the Windows leg of
  `release-desktop.yml`. Windows verify/E2E jobs remain advisory until CI proves
  them reliable.
- Caches: npm (setup-node), `.cache/electron` + `.cache/electron-builder`
  (Electron/electron-builder downloads), and `.cache/ms-playwright` (Playwright
  browsers), keyed by OS/arch/lockfile. Workspace `.cache/` paths keep the
  workflow portable across Linux/macOS/Windows; `apt-get`/`xvfb-run` are
  Linux-only steps.
- Reusable workflows `_verify.yml` and `_e2e.yml` apply `continue-on-error`
  inside the job (`inputs.advisory`) because GitHub Actions does not allow
  `continue-on-error` on a caller job that uses `uses:`.

### Recovery And Re-dispatch

Re-run the workflow or `workflow_dispatch` `publish-npm.yml` with the same tag:
verify/E2E and desktop builds run again; `release-npm.mjs` skips publishing an
already published version but still verifies/smokes it; release assets are
replaced with `--clobber` and then checked. The tag must include this
desktop/release pipeline (v0.0.20+) because the desktop matrix and
release-asset guard run from the tagged tree; pre-#20 tags cannot be rebuilt
through the orchestrator.

### Signing And What Is Verified Without Secrets

No signing secrets are configured yet. The pipeline must stay green with
ad-hoc/unsigned artifacts (partial Apple credentials still fail loudly):

- Automated in CI: expected artifact names and non-empty files per platform
  (7-file set), `SHA256SUMS.txt` generation + verification, GitHub Release
  asset-name set, npm tarball/registry smoke, the Electron
  launch/routes/hide/quit/second-instance smoke, and the Playwright web flow.
- Not verified without secrets or real hardware: Gatekeeper acceptance
  (`spctl`), Developer ID chain/team identity, notarization/stapling,
  Authenticode publisher/chain/timestamp and SmartScreen reputation, installer
  UX, and OS-specific tray/desktop integration. `SHA256SUMS.txt` proves transfer
  integrity, not publisher authenticity. Run the manual smoke checklist below
  for each release; the desktop build logs its signing plan via
  `apps/desktop/scripts/package.mjs` (`macOS signing: ad-hoc`, `Windows signing:
  disabled`, or the enabled modes).

### Version Syncing

`scripts/version-files.mjs` is the single list of versioned manifests (root,
`apps/web`, `apps/desktop`, `packages/core`, `packages/cli`) and internal exact
pins. `scripts/bump.mjs`, `scripts/release-commit.mjs`, and
`scripts/release-npm.mjs` all use it, so `apps/desktop/package.json` and its
`plexus-agent-config` pin stay on the monorepo version.

## Manual Smoke Checklist

Run these against a packaged artifact (not `npm run dev:desktop`) on each OS
after a release build. Record the OS, artifact, arch, and whether it was
signed/notarized.

### macOS (arm64 and x64)

- [ ] App launches from `/Applications` (signed build: no Gatekeeper warning;
      unsigned local build: expected Gatekeeper bypass only for testing).
- [ ] Menu-bar icon appears; menu lists Open Plexus, Skills, Skill Market,
      Rules, MCP Servers, Quit Plexus.
- [ ] Dashboard loads at `http://127.0.0.1:<port>/` (default `7777`, falls back
      when occupied) and routes `/skills`, `/market`, `/rules`, `/mcp`,
      `/backups`, `/debug`, `/team`, `/settings` render.
- [ ] No system Node is installed/needed (test with a minimal `PATH`, e.g.
      `env -i HOME=/tmp/plexus-smoke PATH=/usr/bin:/bin:/usr/sbin:/sbin`).
- [ ] Closing the window hides it (app stays in menu bar); clicking the menu
      bar icon reopens it.
- [ ] Second launch focuses the existing instance instead of starting a second
      server.
- [ ] Quit Plexus stops the owned CLI/Next process group and frees the port.
- [ ] With an external Plexus server already on the preferred port, the app
      reuses it; quitting the app leaves the external server running.
- [ ] State is written under `~/.config/plexus/` only (Chromium profile in
      `~/.config/plexus/desktop/`).

### Windows (x64)

- [ ] NSIS installer installs per-user and creates Start menu/desktop
      shortcuts; uninstall cleans up.
- [ ] Tray icon appears and menu routes work; Dashboard/API routes load at
      loopback.
- [ ] Closing the window hides to tray; Quit Plexus stops the server tree
      (`taskkill /T`) and frees the port.
- [ ] Second launch focuses the existing window.
- [ ] If installed from a signed build, publisher matches the certificate; if
      unsigned, SmartScreen warning is expected.
- [ ] Note any best-effort Windows core issues (symlinks, path handling) and
      record them in the release notes/issue.

### Linux (x64)

- [ ] AppImage runs after `chmod +x`; deb installs via `apt` and provides a
      desktop entry/icon.
- [ ] Tray/appindicator icon appears on a desktop with tray support; menu
      routes work.
- [ ] Closing the window hides to tray; Quit Plexus stops the server and frees
      the port.
- [ ] Dashboard and API routes load over loopback.
- [ ] `~/.config/plexus/` owns all state (including the desktop profile).

## Tested In This Change

What was actually verified locally (macOS 26 arm64, Node 22.23.2, unsigned /
ad-hoc build without signing secrets):

- `npm run verify` and `npm run test:desktop` / `npm run test:scripts` pass.
- `npm run dist:desktop -- --mac --arm64 --dir` produced a working
  `Plexus.app` with `Resources/plexus/{dist,node_modules,package.json}` and a
  137 KB `app.asar` (desktop shell only).
- `npm run dist:desktop -- --mac zip --arm64` produced
  `Plexus-0.0.19-mac-arm64.zip` (134.1 MB) containing the app bundle and the
  `Resources/plexus` runtime.
- Bundled CLI ran through the packaged Electron binary as Node
  (`ELECTRON_RUN_AS_NODE=1`, minimal `PATH`) and served the dashboard and routes
  on loopback.
- The packaged app launched end-to-end (with `--no-sandbox --disable-gpu` only
  because this development sandbox blocks Chromium's own sandbox), served the
  dashboard (`<title>Plexus Agent Config</title>`, all checked routes 200),
  released its port after `SIGTERM`, and exited with code 0. Single-instance
  focus and window hide-to-tray behavior were not exercised in this headless
  sandbox and belong to the manual checklist.
- DMG creation (`hdiutil create`) is blocked by this sandbox
  (`Operation not permitted`); it is exercised on GitHub macOS runners.
- Windows NSIS packaging was cross-built on macOS as a config smoke:
  `--win --x64` produced `Plexus-0.0.19-win-x64-setup.exe` (124.1 MB,
  unsigned) and `release/win-unpacked`. It was **not** launched on Windows and
  is not shippable as-is, because cross-building stages the host's native
  optional deps (e.g. `@img/sharp-darwin-arm64`); the release workflow builds
  Windows on `windows-latest` so native modules match.
- Linux packaging was cross-built on macOS as a config smoke: `--linux --x64`
  produced `Plexus-0.0.19-linux-x86_64.AppImage` (141.3 MB) and
  `Plexus-0.0.19-linux-amd64.deb` (106.0 MB). It was not launched, and like the
  Windows cross-build it stages host native optional deps, so shippable Linux
  and Windows artifacts come from their native runners (`ubuntu-latest`,
  `windows-latest`).
- macOS x64 is built on `macos-15-intel`; it was not run locally.

## CI And Release Automation Verification (Issue #20)

What was verified locally while implementing the CI/release pipeline (macOS
arm64, Node 22.23.2 unless noted; no signing secrets, no tag/release/publish):

- `npm ci` accepts the aligned `package.json`/`package-lock.json` metadata
  (`engines.node`, `yaml` test dependency).
- `npm run verify` passes on Node 22.23.2 (final tree; core 127, CLI 46, web 57,
  desktop 127, scripts 80) and passed earlier on Node 24.18.0 (the npm publish
  job runtime); all builds succeed.
- `npm run typecheck` passes; `npm run test:e2e` passes (10 Playwright web tests
  + 1 Electron smoke test).
- `npm run release:npm:dry` passes end to end without publishing: verify, pack,
  tarball inspection, local install, `plexus help`/`detect`, and packaged
  dashboard HTTP 200. This caught and verified the fix for a pre-existing
  packaging bug where `scripts/bundle-npm-deps.mjs` rewrote bare core imports
  only in `dist/bin.js`, leaving `dist/skills.js` unimportable after install.
- `scripts/release-assets.test.mjs` (28 tests) covers the 7-artifact set,
  per-platform checks, `SHA256SUMS.txt` generation/verification/tamper
  detection, release asset-name assertions, and CLI exit codes.
- `scripts/bundle-npm-deps.test.mjs` (5 tests) covers rewriting and detecting
  bare core specifiers in all compiled CLI modules.
- `scripts/workflows.test.mjs` (21 tests) parses all workflow YAML and asserts
  the single release entry (`publish-npm.yml`), Trusted Publishing job
  placement, verify/E2E/desktop/npm/release gating, caches, Linux-only
  Xvfb/apt steps, timestamp-before-upload ordering, one upload call, the Node
  toolchain files, `.gitattributes` LF enforcement, and the Windows
  clean-profile isolation steps in verify, E2E, and desktop packaging.
- `actionlint` v1.7.12 (local tool, not a repo dependency) reports no issues for
  `.github/workflows/*.yml`; `git diff --check` is clean.
- Windows CI follow-up: reviewed failing PR #23 runs (`verify` Windows: Biome
  CRLF diagnostics; `e2e` Windows: Next build `EPERM` on
  `C:\Users\runneradmin\Application Data`), then added `.gitattributes` LF
  enforcement and clean `USERPROFILE`/`HOME` steps for Windows verify, E2E, and
  desktop packaging. Verified `.gitattributes` produces LF checkouts even with
  `core.autocrlf=true` in a temp Git repo; PowerShell steps were validated by
  YAML/actionlint and workflow tests, not executed on a Windows host.

Not verified locally (needs GitHub-hosted runs or credentials): the full CI
matrix on GitHub runners (Ubuntu 20.19.6/20.x/22.x, macOS 20.x/22.x, advisory
Windows — including the new LF-checkout and clean-profile Windows fixes), the
Linux Xvfb E2E dependency install on `ubuntu-24.04`, macOS/Windows advisory
E2E, the four-platform desktop package matrix, an actual `workflow_dispatch`
recovery run, npm Trusted Publishing publish, GitHub Release asset upload, and
signing/notarization/Gatekeeper/SmartScreen acceptance. The first real tag after
this merges (v0.0.20+) will be the first end-to-end exercise; pre-#20 tags
cannot be rebuilt through the orchestrator.
