import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root resolved from an `e2e/support/*.ts` module. */
export function repoRootFromSupport(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export interface BuildArtifact {
  relativePath: string;
  buildCommand: string;
}

export const WEB_BUILD_ARTIFACTS: BuildArtifact[] = [
  { relativePath: "packages/core/dist/index.js", buildCommand: "npm run build:core" },
  { relativePath: "packages/cli/dist/bin.js", buildCommand: "npm run build:cli" },
  {
    relativePath: "apps/web/.next/BUILD_ID",
    buildCommand: "npm run build -w plexus-agent-config-web",
  },
];

export const DESKTOP_BUILD_ARTIFACTS: BuildArtifact[] = [
  ...WEB_BUILD_ARTIFACTS,
  { relativePath: "apps/desktop/dist/main.js", buildCommand: "npm run build:desktop" },
];

/**
 * E2E runs against production build output; fail with an actionable message
 * instead of letting Next/Electron fail with an opaque error.
 */
export function assertBuildArtifacts(repoRoot: string, artifacts: BuildArtifact[]): void {
  const missing = artifacts.filter(
    (artifact) => !fs.existsSync(path.join(repoRoot, artifact.relativePath)),
  );
  if (missing.length === 0) return;
  throw new Error(
    [
      "E2E smoke tests need production build artifacts, but these are missing:",
      ...missing.map(
        (artifact) => `  - ${artifact.relativePath} (build with: ${artifact.buildCommand})`,
      ),
      'Run "npm run build" first, or "npm run test:all" to run verify + build + E2E.',
    ].join("\n"),
  );
}
