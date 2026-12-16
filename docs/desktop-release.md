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

Prerequisites: Node.js 20 or newer (validated with Node 22), npm, and `npm ci`
at the repository root.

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

`.github/workflows/release-desktop.yml` builds and attaches desktop artifacts:

- **Triggers:** pushing a `vX.Y.Z` tag or manual `workflow_dispatch` with an
  existing tag.
- **Matrix:** `macos-latest` arm64, `macos-15-intel` x64, `windows-latest` x64
  (`nsis`), `ubuntu-latest` x64 (`AppImage`, `deb`).
- **Build:** Node 22, `npm ci`, Electron caches under `.cache/` (cached by
  `actions/cache`), then `npm run dist:desktop -- <target args>`.
- **Artifacts:** uploaded as workflow artifacts per matrix entry, then a
  publish job downloads them and runs `gh release upload <tag> --clobber`.
  `release.yml` normally creates the GitHub Release; the publish job waits for
  it and creates it if necessary.
- **Signing secrets:** mapped from the GitHub Secrets table above per platform;
  empty secrets produce unsigned/ad-hoc artifacts.

Version syncing: `scripts/version-files.mjs` is the single list of versioned
manifests (root, `apps/web`, `apps/desktop`, `packages/core`, `packages/cli`)
and internal exact pins. `scripts/bump.mjs`, `scripts/release-commit.mjs`, and
`scripts/release-npm.mjs` all use it, so `apps/desktop/package.json` and its
`plexus-agent-config` pin stay on the monorepo version.

`release.yml` and `publish-npm.yml` remain separate workflows; aligning release
gating/checksums across workflows is tracked in issue #20.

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
