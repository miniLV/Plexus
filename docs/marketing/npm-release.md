# npm Release

Plexus keeps the product name, but the public npm package name is
`plexus-agent-config` because the unscoped `plexus` package is already taken.
The installed binary is still `plexus`. The first public npm release started at
`0.0.1`; use the current root `package.json` version for future releases.

## Package

Publish one public package:

- `plexus-agent-config`

The CLI package bundles the internal core and web packages. The bundled web
package includes the built Next.js `.next` output so a global install can start
the dashboard without cloning the monorepo.

## Release Commands

```bash
export PATH="$HOME/.nvm/versions/node/v20.19.6/bin:$PATH"
npm run release:npm:dry
```

The dry-run command builds the monorepo, creates the npm tarball, inspects the
published manifest, installs the tarball into a temporary project, then runs:

- `plexus help`
- `plexus detect`
- `plexus start -p <random-port>`
- `curl /` equivalent HTTP check

To publish manually from a logged-in local machine:

```bash
npm login
npm run release:npm
```

The publish command publishes the same verified tarball, checks `latest` on the
npm registry, then installs `plexus-agent-config@latest` in a fresh temporary
project and repeats the CLI/dashboard smoke test.

After publishing, users should be able to run:

```bash
npm install -g plexus-agent-config
plexus
```

For one-off use:

```bash
npx -y plexus-agent-config@latest start
```

## GitHub Actions Publishing

The release entry point is `.github/workflows/publish-npm.yml` (display name
`release`). It runs on tags matching `v*.*.*` and on manual `workflow_dispatch`
with an existing tag, and orchestrates the whole release:

1. resolve and validate the tag and its package version;
2. run the full `verify` matrix (`npm run verify` + `npm run typecheck`) and the
   required Playwright + Electron smoke E2E gate on Linux;
3. build the four-platform desktop artifacts (`release-desktop.yml`);
4. publish npm (`npm run release:npm`, Node 24) using Trusted Publishing;
5. create/update the GitHub Release, generate + verify `SHA256SUMS.txt`, check
   the release timestamp before uploading, upload once, and assert the asset
   names (`release.yml`).

> **Do not rename `publish-npm.yml`.** npm Trusted Publishing validates the
> entry/calling workflow filename, and `plexus-agent-config` is configured for
> `publish-npm.yml` (issue #1). Do not move npm publish into a reusable
> `workflow_call` workflow invoked from `release.yml`, and do not add tag
> triggers to `release.yml`/`release-desktop.yml` — both are reusable helpers
> called from `publish-npm.yml`. If the entry workflow ever has to be renamed,
> update the npm Trusted Publisher setting first.

Configure npm once:

1. Open `plexus-agent-config` on npmjs.com.
2. Go to **Settings -> Trusted publishing**.
3. Add a GitHub Actions trusted publisher:
   - Organization or user: `miniLV`
   - Repository: `Plexus`
   - Workflow filename: `publish-npm.yml`
   - Environment name: leave empty unless GitHub environments are added later.
4. Keep `id-token: write` on the `npm` job in `publish-npm.yml` (it is granted
   at job level, not workflow-wide).

After this, do not add `NPM_TOKEN` to GitHub Secrets for the normal release
path. npm Trusted Publishing uses short-lived OIDC credentials and npm
provenance for GitHub-hosted runners.

The release flow becomes:

```bash
npm run release:patch
```

That script runs `verify`, bumps versions, commits, and pushes the version tag,
which triggers the orchestrator. If you create a version commit/tag manually
instead, push the tag to trigger the same pipeline. The pipeline verifies the
tarball before publishing, gates publishing on the verify/E2E/desktop steps, and
verifies the npm registry package after publishing. Re-running or manually
dispatching the same tag is idempotent (an already published version is skipped
and verified; release assets are replaced with `--clobber`).

## Verification Contract

Before publishing, the release path must pass:

```bash
npm run verify        # browser-free; also re-run inside the npm publish job
npm run test:e2e      # separate required CI/release gate (not part of verify)
npm run release:npm:dry
```

The CI/release workflows are covered by `scripts/workflows.test.mjs`, and the
release artifact/checksum guards by `scripts/release-assets.test.mjs` (both run
in `npm run test:scripts`).

The release script verifies:

- `plexus help` prints usage.
- `plexus detect` can import `plexus-agent-config-core`.
- `plexus start -p <port>` starts the packaged web dashboard.
- `curl http://localhost:<port>/` returns `200`.
- the tarball contains vendored `core` and `web` packages.
- every published CLI `dist/*.js` module imports the vendored core instead of a
  bare `plexus-agent-config-core` specifier.
- the published manifest does not depend on unpublished internal packages.
- `prepack`/`postpack` temporary files are cleaned before the script exits.
