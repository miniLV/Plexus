# Desktop Release Guide

This guide covers build, packaging, release, and smoke-testing the Plexus
desktop app. The desktop shell is **Tauri 2** (Rust + system WebView); it
bundles Node.js 20 and the Next.js standalone dashboard, so end users do **not**
need Node.js, npm, or a cloned repository.

## What Ships

- `apps/desktop/src-tauri` is the Tauri shell. It starts or reuses the local
  dashboard server, shows the existing Next.js UI in a native window, and
  provides the tray/menu, single-instance behavior, and quit cleanup.
- The dashboard runtime is Next.js `output: "standalone"` plus `static/` and
  `public/`, staged under `<resources>/plexus` (see `apps/desktop/src/staging.ts`).
  The unused image optimizer (`sharp` and `@img`) is pruned.
- Node **20.19.6** (matching `.nvmrc`) is bundled as the Tauri sidecar
  `node`/`node.exe`; it runs `apps/web/server.js` directly. The desktop app does
  not bundle the `plexus` CLI.
- Apple code signing is **ad-hoc/unsigned when no credentials are configured**;
  see [Signing And Notarization](#signing-and-notarization). Sparkle update
  signing is separate and required for macOS package builds
  (`SPARKLE_PRIVATE_KEY`).
- macOS bundles Sparkle **2.11.1**. **Check for Updates…** in the menu-bar menu
  runs a user-initiated Sparkle check (no background checks and no silent
  install), downloads the architecture-specific update, verifies its EdDSA
  signature, then replaces and relaunches the app.
- The canonical Plexus store remains `~/.config/plexus/`. Desktop logs are
  written to `~/.config/plexus/desktop/server.log` (override with
  `PLEXUS_DESKTOP_LOG_DIR`). Tauri/WebView profile data is managed by the OS.

Release artifacts keep the existing names:

| Platform | Arch | Artifact |
|---|---|---|
| macOS | arm64 | `Plexus-<version>-mac-arm64.dmg`, `Plexus-<version>-mac-arm64.zip` |
| macOS | x64 | `Plexus-<version>-mac-x64.dmg`, `Plexus-<version>-mac-x64.zip` |
| macOS update feed | arm64 | `appcast-arm64.xml` |
| macOS update feed | x64 | `appcast-x64.xml` |
| Windows | x64 | `Plexus-<version>-win-x64-setup.exe` (NSIS installer) |
| Linux | x64 | `Plexus-<version>-linux-x86_64.AppImage`, `Plexus-<version>-linux-amd64.deb` |

The desktop executable inside the bundle is named `plexus-desktop` (the npm CLI
remains `plexus`); this avoids a `/usr/bin/plexus` collision between the deb and
a globally installed CLI. The app is `Plexus.app` / **Plexus** in menus, with
identifier `com.minilv.plexus`.

## Install And First Launch

Download the artifact for your platform from the GitHub Releases page for the
version you want.

### macOS

1. Open the `.dmg` (or unzip the `.zip`) and copy `Plexus.app` into
   `/Applications`.
2. Launch Plexus. The first launch starts the bundled dashboard server, opens
   the main window, and adds the Plexus menu-bar icon.
3. Closing the window hides it to the menu bar; use **Quit Plexus** (menu bar
   menu or Cmd+Q) to stop the app and its owned dashboard server.
4. The menu-bar menu opens **Open Plexus**, **Skills**, **Skill Market**,
   **Rules**, and **MCP Servers** directly, and offers **Check for Updates…**.
   The update check contacts GitHub only when chosen and verifies the published
   update against the EdDSA key embedded in the app.

Gatekeeper behavior depends on signing:

- A **signed and notarized** release launches without Gatekeeper warnings.
- The current **ad-hoc** build is not notarized. macOS may report that Plexus
  cannot be opened or is damaged. For local testing, remove the quarantine flag:

  ```bash
  xattr -dr com.apple.quarantine /Applications/Plexus.app
  open /Applications/Plexus.app
  ```

  Do not instruct end users to bypass Gatekeeper for public releases; publish a
  signed + notarized build instead.

macOS 12+ is required (Tauri WKWebView is built in; Sparkle 2.11 also requires
macOS 12). The bundled Node binary is arm64 on Apple Silicon and x64 on Intel;
use the matching artifact and its matching update feed.

### Windows

1. Run `Plexus-<version>-win-x64-setup.exe` and complete the NSIS installer
   (per-user install; you can change the destination directory).
2. Launch **Plexus** from the Start menu or desktop shortcut. The tray icon lists
   the dashboard routes and **Quit Plexus**.
3. Closing the window hides it to the tray; quitting stops the owned server and
   closes the window.

Windows needs **WebView2** (normally preinstalled on Windows 10/11; the Tauri
installer can bootstrap it when missing). Until Windows signing is configured,
the installer is unsigned and SmartScreen may warn ("Windows protected your PC").
Use **More info → Run anyway** for testing only.

> **Windows support status:** Plexus core support for Windows is best-effort
> only; macOS/Linux symlink behavior remains the baseline. The desktop
> installer and tray/window lifecycle are built by the release workflow; see the
> smoke checklist below and record your result when testing a build.

### Linux

- **AppImage:** `chmod +x Plexus-<version>-linux-x86_64.AppImage` and run it.
  If FUSE is unavailable, use `./Plexus-<version>-linux-x86_64.AppImage --appimage-extract-and-run`.
- **deb:** `sudo apt install ./Plexus-<version>-linux-amd64.deb`, then launch
  **Plexus** from the application menu (or run `plexus-desktop`).

Tauri uses the system **WebKitGTK 4.1** runtime (and GTK 3), which most desktop
distributions already provide; install `libwebkit2gtk-4.1-0` / `webkit2gtk`
from your distribution if needed. The tray icon (color icon on Linux) lists the
dashboard routes and **Quit Plexus**. Closing the window hides it to the tray;
**Quit Plexus** stops the owned server. On desktops without tray/AppIndicator
support, use the running window; quitting via the OS session/signal still stops
the server.

## Local Build

Prerequisites:

- Node.js `^20.19.0 || >=22.12.0` (`.nvmrc` pins `20.19.6`; validated with Node
  22.23.2), npm, and `npm ci` at the repository root.
- Rust ≥1.85 (the shell crate's `rust-version`; Tauri 2.11.6 itself requires
  ≥1.77.2) and Cargo. This was developed with Rust 1.85.0.
- Tauri CLI 2.13.1 is installed by `npm ci` (`@tauri-apps/cli`).
- Native build prerequisites:
  - macOS: Xcode Command Line Tools.
  - Windows: MSVC build tools + WebView2 runtime.
  - Linux (Debian/Ubuntu):
    `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf xdg-utils`.

The desktop build can be run on the matching host platform:

```bash
npm ci
npm run dist:desktop                              # current platform + host arch
npm run dist:desktop -- --mac --arm64             # macOS arm64 (dmg + zip)
npm run dist:desktop -- --mac --x64               # macOS x64 (run on an Intel Mac)
npm run dist:desktop -- --win --x64               # Windows x64 NSIS installer
npm run dist:desktop -- --linux --x64             # Linux x64 AppImage + deb
npm run dist:desktop -- --mac --arm64 --dir       # unpacked Plexus.app for local smoke
npm run stage:desktop                             # stage runtime + Node sidecar + Sparkle (macOS)
npm run dev:desktop                               # stage + launch Tauri dev
npm run test:desktop                              # Vitest for staging/packaging/Sparkle/scripts
npm run test:desktop:rust                         # Rust shell tests (stage runtime first)
```

Tauri builds installers only on the target platform; the release matrix runs one
runner per platform/arch. `--dir` builds an unpacked app/binary instead of
installers and is useful in restricted sandboxes (creating a `.dmg` needs
`hdiutil`, which may be denied). macOS package builds also need a Sparkle sign-in
key (see [Signing And Notarization](#signing-and-notarization)); `npm run
dev:desktop` downloads Sparkle but does not require the key because the updater
is inert outside the app bundle.

`npm run dist:desktop -- <args>` runs:

1. `npm run build` (core, web with `output: "standalone"`, CLI, desktop helper
   TypeScript) unless `--skip-build` is passed.
2. Stages the Next standalone runtime into `apps/desktop/src-tauri/resources/plexus`
   and downloads/caches Node 20.19.6 for the target at
   `apps/desktop/src-tauri/binaries/node-<target-triple>` (`.exe` on Windows).
3. Validates the Tauri config, binary name, resource/sidecar layout, and version
   sync (`tauri.conf.json` uses `"version": "../package.json"`; `Cargo.toml` and
   `Cargo.lock` must match the desktop version).
4. Runs `tauri build --target <triple>` with explicit bundles: macOS `app,dmg`,
   Windows `nsis`, Linux `appimage,deb`.
5. Copies/renames outputs into `apps/desktop/release/` using the stable names
   above; macOS `.app` is zipped with `ditto` (preserving symlinks/metadata).

Generated paths are gitignored:

- `apps/desktop/src-tauri/resources/plexus` — staged runtime.
- `apps/desktop/src-tauri/binaries/node-<triple>` — Node sidecar.
- `apps/desktop/src-tauri/Sparkle.framework` — staged Sparkle framework.
- `apps/desktop/src-tauri/Info.plist` — generated Sparkle update settings.
- `apps/desktop/src-tauri/target/` — Cargo/Tauri build output.
- `apps/desktop/src-tauri/gen/` — Tauri-generated ACL schemas.
- `apps/desktop/.cache/node/` — downloaded Node archives.
- `apps/desktop/.cache/sparkle/` — downloaded Sparkle archive and signed tools.
- `apps/desktop/release/` — final artifacts.

Notes:

- Node archives are downloaded from `nodejs.org/dist/v20.19.6`; the archive
  cache lets offline/repeat builds reuse them. Only the `node`/`node.exe` binary
  is staged.
- `--skip-build` reuses an existing workspace build (including
  `apps/web/.next/standalone`) and is useful when iterating on packaging.
- Windows: Next's build can fail with `glob error ... EPERM ... Application Data`
  when the profile contains junction points. Point `USERPROFILE`/`HOME` at a
  clean temp directory; the release workflow does this automatically.
- `npm run dev:desktop` runs the **production standalone** dashboard inside
  Tauri dev (not `next dev`); rerun it after changing `apps/web`.
- `-- <tauri args>` forwards extra arguments to `tauri build`; keep the default
  explicit `--bundles` unless you know how artifact collection maps them.
- `apps/desktop` helper TypeScript is compiled to `apps/desktop/dist/`; Tauri
  testing (`cargo test`) can run without the helper build once the
  resource/config files exist, but packaging requires `npm run build` (or
  `--skip-build` after one).

### What Gets Staged

```text
<resources>/plexus/                 # Tauri resource target "plexus"
├── package.json
├── apps/web/
│   ├── server.js                   # Next standalone server entry
│   ├── .next/                      # standalone server chunks + static/
│   └── public/                     # favicons, docs assets
├── packages/                       # minimal traced workspace files
└── node_modules/                   # minimal standalone closure (no sharp/@img)
```

The runtime is started directly with the bundled Node:

```text
node <resources>/plexus/apps/web/server.js
```

with `HOSTNAME=127.0.0.1`, `PORT=<probe result>`, and `NODE_ENV=production`.
No system `node` is used in packaged builds.

### Tauri Shell Behavior

- **Server reuse / single server:** the shell probes `PLEXUS_PORT` (or
  `--port`, default `7777`) and the next 19 ports. A reachable Plexus dashboard
  is reused (and left running on quit); the first free port starts the bundled
  standalone server. A second app launch uses Tauri's single-instance plugin to
  focus the existing window instead of starting another server.
- **Window lifecycle:** closing the window hides it to the tray/menu bar;
  **Quit Plexus**, Cmd+Q, or an OS quit stops the owned Node process (reused
  external servers are not killed) and exits.
- **Tray / menu bar:** `Open Plexus`, `Skills`, `Skill Market`, `Rules`,
  `MCP Servers`, and `Quit Plexus`. Route entries show/focus the window and
  navigate to the matching route. The icon is a template image on macOS and a
  color icon on Windows/Linux.
- **External links:** same-origin navigation stays in the window; other
  http(s)/mailto links open in the system browser; unsafe schemes and malformed
  URLs are denied.
- **Startup failures:** the loading page transitions to an error page/dialog
  with the server log path; any owned child is terminated and the app exits.
- **Dev/test env:** `PLEXUS_DESKTOP_RUNTIME_DIR`, `PLEXUS_DESKTOP_NODE_BIN`,
  `PLEXUS_DESKTOP_LOG_DIR`, and `PLEXUS_PORT` override packaged resolution.
  `npm run dev:desktop` sets the first two for you.

### macOS Hardened Runtime And Node

Tauri builds macOS with `hardenedRuntime: true` and signs the app plus the
bundled Node sidecar. `src-tauri/entitlements.plist` carries the V8/JIT
entitlements Node 20 needs (`allow-jit`, `allow-unsigned-executable-memory`,
`disable-executable-page-protection`, `allow-dyld-environment-variables`,
`disable-library-validation`). Without them the sidecar aborts at startup with
a V8 CodeRange OOM. Keep these entitlements when enabling Developer ID signing
and notarization; Tauri signs both the app executable and the sidecar. Any
macOS artifact built before the entitlements were added must be rebuilt; it may
open the window but the bundled Node sidecar will crash.

## Signing And Notarization

There are two independent signing layers on macOS:

| Layer | Purpose | Source |
|---|---|---|
| Apple code signing + notarization | Gatekeeper trusts the app bundle | Optional `APPLE_*` secrets (Tauri) |
| Sparkle Ed25519 signing | Sparkle trusts the downloaded update archive | Required `SPARKLE_PRIVATE_KEY` secret |

**Current state:** Apple Tauri signing credentials are not configured, so
macOS builds are ad-hoc signed (`bundle.macOS.signingIdentity: "-"`) when the
`APPLE_*` secrets are absent; Windows builds are unsigned. The old
Electron-builder env vars (`CSC_LINK`, `WIN_CSC_LINK`, …) are no longer read.
Sparkle signing is configured separately and is required for macOS package
builds — `scripts/package.mjs` and the release workflow fail when it is missing.

### Sparkle Update Signing (Required)

1. Run `npm run stage:desktop` once to download the pinned Sparkle tools into
   `apps/desktop/.cache/sparkle/2.11.1/bin/` (the release archive is
   checksum-verified).
2. Generate/export a Sparkle Ed25519 key:

   ```bash
   apps/desktop/.cache/sparkle/2.11.1/bin/generate_keys
   # keep the private key safe, then export it:
   apps/desktop/.cache/sparkle/2.11.1/bin/generate_keys -x sparkle_private_key.txt
   ```

   The exported file contains Sparkle's base64-encoded 32-byte EdDSA seed.
   `generate_keys` stores the key in the login Keychain; the export is the
   value the build needs. Back the secret up outside CI: losing it prevents
   existing installs from accepting future updates unless Sparkle's key-rotation
   path is available (it requires a Developer ID-signed, notarized release).
3. Add the exported value as the repository secret:

   ```bash
   gh secret set SPARKLE_PRIVATE_KEY < sparkle_private_key.txt
   rm sparkle_private_key.txt
   ```

   The public key is derived from this seed at build time and embedded as
   `SUPublicEDKey`. If both `SPARKLE_PRIVATE_KEY` and the optional
   `SPARKLE_PUBLIC_ED_KEY` are present, the package script fails unless they
   match.
4. Local builds:

   ```bash
   export SPARKLE_PRIVATE_KEY="$(cat /secure/path/sparkle_private_key.txt)"
   npm run dist:desktop -- --mac --arm64 --dir
   ```

   A local build that only checks update UI can provide `SPARKLE_PUBLIC_ED_KEY`
   instead; it cannot sign update archives.

The app embeds one feed URL per architecture:

```text
https://github.com/miniLV/Plexus/releases/latest/download/appcast-<arch>.xml
```

The release workflow overrides the host with the current repository through
`SPARKLE_FEED_BASE_URL`. The app's Sparkle settings disable background checks,
automatic downloads, and automatic installation; **Check for Updates…** is the
only update network request. Builds published before this feature have no
updater, so users must manually install the first Sparkle-enabled release once;
subsequent updates can come from the menu bar. `SUVerifyUpdateBeforeExtraction` and
`SURequireSignedFeed` are enabled, so Sparkle verifies the signed appcast before
trusting update metadata and verifies the archive signature before extraction.

### Apple Signing And Notarization (Optional)

The release workflow maps these optional repository secrets into Tauri's
environment:

- `APPLE_CERTIFICATE` (base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD`, and
  `APPLE_SIGNING_IDENTITY` (for example
  `Developer ID Application: Plexus (TEAMID)`)
- notarization via `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`

When the Apple secrets are present, `APPLE_SIGNING_IDENTITY` overrides the
ad-hoc `signingIdentity: "-"` in `tauri.conf.json`. Keep the entitlements in
`entitlements.plist` (especially the Node JIT entitlements), and verify both the
app executable and bundled Node sidecar remain signed. Empty secrets are
stripped before Tauri runs; without the Apple secrets, macOS remains an ad-hoc
build and Gatekeeper warnings still apply. The app update path itself uses
Sparkle's EdDSA verification and does not depend on Apple notarization.

Windows Authenticode signing remains a follow-up: configure
`bundle.windows.certificateThumbprint` / `digestAlgorithm` / `timestampUrl` (or
`signCommand`) and provide the certificate in the release runner. Do not
publish unsigned builds as if they were signed.

## Release Workflow

`.github/workflows/publish-npm.yml` remains the single `v*.*.*` tag /
`workflow_dispatch` entry (required by npm Trusted Publishing). It runs:

1. `resolve` — read the tag/version.
2. `verify` — reusable `_verify.yml` Node/test/build matrix.
3. `e2e` — reusable `_e2e.yml` browser E2E (web only; Electron smoke was
   removed with the Electron shell).
4. `desktop` — reusable `release-desktop.yml`: four-platform Tauri matrix
   (macOS arm64 on `macos-latest`, macOS x64 on `macos-15-intel`, Windows x64,
   Linux x64). Each leg installs Node 22 for build scripts, Rust stable, Tauri
   Linux system dependencies (Linux only), caches Cargo + `apps/desktop/.cache/node`,
   runs `npm run dist:desktop -- <args>`, and on macOS generates
   `appcast-<arch>.xml` with that architecture's signed update archive. It then
   verifies expected artifacts and uploads them. `SPARKLE_PRIVATE_KEY` is
   required for the macOS legs.
5. `npm` — publishes the CLI via Trusted Publishing.
6. GitHub Release helper (`release.yml`) — verifies the 9 desktop/update
   artifacts + `SHA256SUMS.txt`, creates/updates the release, and asserts the
   asset set.

`release-desktop.yml` and `release.yml` are reusable helpers and have no tag or
dispatch triggers; `publish-npm.yml` keeps its filename.

Operational note: hosted `macos-latest` runners can stay queued for long stretches.
When that happens, the release can be re-dispatched (`workflow_dispatch` on
`publish-npm.yml` with the existing tag) from a temporary branch that sets the
release verify job and the `macos-arm64` matrix entry to `macos-15-intel` and
installs the `aarch64-apple-darwin` Rust target so the arm64 app cross-builds on
the Intel runner. v0.0.23 was produced this way; the resulting arm64/x64 zips
were downloaded and verified (binary architectures, JIT entitlements, deep
codesign). Delete the temporary branch after the release.

CI (`.github/workflows/ci.yml`) adds a required `desktop` job on
`ubuntu-24.04`: Rust stable + Tauri Linux deps, `npm run dist:desktop -- --linux --x64`,
`cargo test` for the Rust shell, and a Linux artifact-set check. The `verify`
matrix still runs the Node unit tests/builds across Node 20.19.6/20.x/22.x and
macOS/Windows; browser E2E remains a separate required Linux job.

### Signing Env In The Workflow

`release-desktop.yml` maps:

- `SPARKLE_PRIVATE_KEY` — required for the macOS package and appcast steps;
- `SPARKLE_FEED_BASE_URL` — derived from the repository, not a secret;
- optional `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
  `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`.

The desktop package script strips blank Tauri signing values before invoking
Tauri because an empty `APPLE_CERTIFICATE` or `APPLE_SIGNING_IDENTITY` would be
treated as a configured but invalid credential. The Sparkle private key is
available to the macOS package/appcast steps, and is removed from the Tauri
child environment after Info.plist is rendered.

## Version Sync

`scripts/version-files.mjs` lists the versioned manifests, internal exact pins,
and the Tauri Cargo files:

- `package.json`, `apps/web/package.json`, `apps/desktop/package.json`,
  `packages/core/package.json`, `packages/cli/package.json`,
  `package-lock.json`
- `apps/desktop/src-tauri/Cargo.toml` and `Cargo.lock` (the `plexus` package)
- internal pins: `apps/web → core`, `packages/cli → core` + `web`

`apps/desktop` no longer depends on the CLI. `tauri.conf.json` reads its version
from `apps/desktop/package.json` (`"version": "../package.json"`), while
`Cargo.toml`/`Cargo.lock` carry the same version and are updated by
`scripts/bump.mjs`; `resolveBuildVersion()` and the npm release preflight fail on
drift. Run `node scripts/bump.mjs --dry` to preview the plan.

## Manual Smoke Checklist

Run on a machine without a system Node on `PATH` where possible. Use a temporary
`HOME`/`USERPROFILE` for an isolated store, and verify the log at
`~/.config/plexus/desktop/server.log`.

- [ ] Install/launch `Plexus.app` / `Plexus` setup / AppImage / deb.
- [ ] Window loads the dashboard; `/`, `/skills`, `/market` (mock or network),
      `/rules`, `/mcp` render; API calls work.
- [ ] Tray/menu lists Open Plexus, Skills, Skill Market, Rules, MCP Servers,
      Quit Plexus; macOS also lists Check for Updates…; each route
      focuses/navigates the window.
- [ ] (macOS) Plexus.app embeds Sparkle.framework and its Info.plist contains
      the `appcast-<arch>.xml` feed URL and `SUPublicEDKey`.
- [ ] (macOS) `appcast-<arch>.xml` contains the signed enclosure and a
      `sparkle-signatures:` feed signature; `SURequireSignedFeed` is set.
- [ ] (macOS) Check for Updates… opens Sparkle's native UI and reports
      up-to-date/no-update gracefully; no update request is made before the
      command is chosen. The update menu is absent on Windows/Linux.
- [ ] (macOS, previous published build → this build) Sparkle downloads the
      matching architecture, verifies its signature, installs, and relaunches;
      the owned Node server is stopped and no orphan remains.
- [ ] Closing the window hides it; reopening from tray/menu bar shows it.
- [ ] Launching a second instance focuses the existing window (no second
      dashboard server).
- [ ] Quit Plexus / Cmd+Q stops the owned Node server (port released); quit
      does not kill a reused external server.
- [ ] External links open in the system browser; unsafe schemes are blocked.
- [ ] Start the app with an occupied preferred port and verify it scans/reuses
      or picks the next free port.
- [ ] Delete/corrupt the staged runtime in a scratch build and verify the
      startup error page/dialog includes the log path and no Node child remains.
- [ ] (macOS) Ad-hoc Gatekeeper warning acknowledged for local testing only;
      (Windows) SmartScreen warning; (Linux) WebKitGTK/tray behavior.
- [ ] Confirm the app works when Node is not installed on `PATH`.
- [ ] Launch from Finder with CLI-installed agents on the user's shell `PATH`;
      the dashboard agent count matches a terminal-launched dashboard, and
      `server.log` reports the restored login-shell `PATH`.

## Size Evidence

Sizes are the actual v0.0.23 GitHub Release assets (decimal MB, `bytes / 1e6`),
compared with the v0.0.22 Electron assets. The local macOS build measured
40.5 MB for the arm64 zip; the release asset is 39.8 MB.

| Artifact | Electron v0.0.22 | Tauri v0.0.23 | Change |
|---|---|---|---|
| macOS arm64 `.dmg` | 143.9 MB | 38.5 MB | -73% |
| macOS arm64 `.zip` | 144.4 MB | 39.8 MB | -72% |
| macOS x64 `.dmg` | 149.2 MB | 39.9 MB | -73% |
| macOS x64 `.zip` | 149.8 MB | 41.2 MB | -72% |
| Windows x64 `setup.exe` | 131.0 MB | 23.9 MB | -82% |
| Linux x64 `.AppImage` | 155.9 MB | 124.4 MB | -20% |
| Linux x64 `.deb` | 117.7 MB | 45.3 MB | -62% |

What changed in the runtime: Electron/Chromium and electron-builder were removed
(Tauri uses the OS WebView); the Next.js runtime moved from a full CLI
dependency closure (~160 MB) to `output: "standalone"` (staged runtime ~29 MB
after pruning `sharp`/`@img`); Node 20.19.6 is bundled as a sidecar (84 MiB on
macOS arm64; 93 MiB on Linux x64). The packaged macOS arm64 `Plexus.app` is
~117 MiB uncompressed (Tauri binary ~3.4 MiB, Node ~84 MiB, runtime ~34 MiB on
disk). The remaining size is dominated by the Node binary and the Next server
runtime, not the Tauri shell.

The Linux AppImage is larger than the deb because AppImage bundles the system
WebKitGTK/GTK dependency closure plus the Node sidecar; the deb relies on the
distro's WebKitGTK. Slimming the Linux Node sidecar (e.g. stripping debug info)
and AppImage dependency trimming are possible follow-ups; the mac/Windows/deb
artifacts already show the large Electron/Chromium reduction.

Release assets for v0.0.23 were built by the four-platform matrix. On macOS the
arm64 app was cross-built on an Intel runner with the `aarch64-apple-darwin`
Rust target (both released zips were downloaded and verified: matching binary
architectures, JIT entitlements, deep codesign); DMG creation needs `hdiutil`,
so it cannot run in the local sandbox. The `--dir` build produces
`apps/desktop/release/Plexus.app`; a normal macOS build collects
`Plexus-<version>-mac-arm64.dmg` + `.zip` and the release job adds
`appcast-arm64.xml`/`appcast-x64.xml`. Sparkle's universal framework adds about
3 MB uncompressed to the macOS app; update the size table after a release
measures it.

## History And Follow-Ups

- Issue #24 tracks the Electron → Tauri 2 migration.
- Issue #30 tracks macOS Sparkle auto-update and the Windows update decision.
- Apple Developer ID and Windows Authenticode credentials are still not
  provisioned; ad-hoc/unsigned builds remain the default until the optional
  signing secrets are configured.
- Tauri desktop automation is covered by Rust unit tests, staging/packaging
  Vitest tests, the Linux CI build, and the manual checklist above; Playwright
  `_electron` smoke coverage was removed with Electron. A WebDriver/launch smoke
  for packaged Tauri apps across all four platforms is future work.
- The v0.0.23 macOS artifacts were verified by downloading the release zip:
  arm64/x64 executables and Node sidecars have the matching architectures,
  arm64 carries the JIT entitlements, and codesign deep-strict verification
  passes. All seven v0.0.23 assets match `SHA256SUMS.txt`; releases from this
  change onward add the two Sparkle appcasts (nine desktop/update assets). Full
  installer UX/tray checks on Windows and Linux remain manual.
- macOS auto-update is implemented with Sparkle (issue #30); Windows update
  support remains TBD (WinSparkle vs the official Tauri updater). Launch-at-login
  and a separate compact menu-bar panel remain out of scope.
