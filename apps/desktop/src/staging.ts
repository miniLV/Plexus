/**
 * Stage the Next.js standalone dashboard for the Tauri desktop shell.
 *
 * The Tauri config bundles `resources/plexus` to `$RESOURCE/plexus` and the
 * Rust shell starts `<runtime>/apps/web/server.js` with the bundled Node
 * sidecar. The staging layout therefore preserves the monorepo-relative
 * structure Next emits in `apps/web/.next/standalone`:
 *
 * ```text
 * src-tauri/resources/plexus/
 * ├── apps/web/server.js
 * ├── apps/web/.next/{BUILD_ID,server,static,...}
 * ├── apps/web/public/
 * ├── node_modules/           # minimal standalone closure (sharp/@img pruned)
 * └── package.json           # standalone trace root manifest
 * ```
 *
 * `next build` does not copy `static/` or `public/` into the standalone tree,
 * so staging overlays both from the canonical `apps/web` build output. The
 * unused image optimizer (`sharp` + `@img`) is pruned: Plexus has no
 * `next/image` optimization path, and removing it keeps the bundled runtime
 * small and platform-independent.
 */
import { type Dirent, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { summarizeDirectory, toPosixPath } from "./fs-utils.js";

/** Stage directory, relative to `apps/desktop`. */
export const DEFAULT_STAGE_DIR = "src-tauri/resources/plexus";

/** Image-optimizer packages pruned from the staged standalone runtime. */
export const PRUNED_IMAGE_OPTIMIZER_PACKAGES = ["node_modules/@img", "node_modules/sharp"] as const;

export class StageRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StageRuntimeError";
  }
}

export interface StageRuntimeOptions {
  /** Repository root containing `apps/web`. */
  repoRoot: string;
  /** `apps/desktop` workspace directory. */
  appDir: string;
  /** Defaults to `<appDir>/src-tauri/resources/plexus`. */
  stageDir?: string;
  log?: (message: string) => void;
}

export interface StageRuntimeResult {
  stageDir: string;
  files: number;
  bytes: number;
  /** Paths pruned from the staged tree, relative to `stageDir` (posix). */
  pruned: string[];
}

const REQUIRED_STANDALONE_FILES = ["apps/web/server.js"] as const;
const REQUIRED_STAGED_FILES = [
  "apps/web/server.js",
  "apps/web/.next/BUILD_ID",
  "node_modules/next/package.json",
] as const;
const REQUIRED_STAGED_DIRECTORIES = [
  "apps/web/.next/static",
  "apps/web/public",
  "node_modules",
] as const;

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

function relativeToRepo(repoRoot: string, target: string): string {
  const relative = path.relative(repoRoot, target);
  return relative && !relative.startsWith("..") ? relative : target;
}

interface StandaloneInputs {
  standaloneDir: string;
  staticDir: string;
  publicDir: string;
}

/**
 * Validate the build outputs staging depends on before touching the stage
 * directory. Errors name the exact missing path and the command that produces
 * it so a stale or non-standalone build never ships a broken app.
 */
function resolveStandaloneInputs(repoRoot: string, webDir: string): StandaloneInputs {
  const standaloneDir = path.join(webDir, ".next", "standalone");
  const staticDir = path.join(webDir, ".next", "static");
  const publicDir = path.join(webDir, "public");
  const problems: string[] = [];

  if (!isDirectory(standaloneDir)) {
    problems.push(
      `Next.js standalone output is missing at ${relativeToRepo(repoRoot, standaloneDir)}. Run "npm run build" (or "npm run build -w plexus-agent-config-web") at the repository root; apps/web/next.config.mjs must set output: "standalone".`,
    );
  } else {
    for (const relative of REQUIRED_STANDALONE_FILES) {
      if (!isFile(path.join(standaloneDir, ...relative.split("/")))) {
        const singleAppEntry = path.join(standaloneDir, "server.js");
        if (relative === "apps/web/server.js" && isFile(singleAppEntry)) {
          problems.push(
            `Next.js standalone output uses a single-app layout (${relativeToRepo(repoRoot, singleAppEntry)}) instead of the expected monorepo layout (apps/web/server.js). Keep outputFileTracingRoot at the repository root and rerun "npm run build".`,
          );
        } else {
          problems.push(
            `Next.js standalone output at ${relativeToRepo(repoRoot, standaloneDir)} is missing ${relative}; rerun "npm run build" after checking apps/web/next.config.mjs.`,
          );
        }
      }
    }
    if (!isDirectory(path.join(standaloneDir, "node_modules"))) {
      problems.push(
        `Next.js standalone output at ${relativeToRepo(repoRoot, standaloneDir)} has no node_modules directory; rerun "npm run build".`,
      );
    }
  }

  if (!isDirectory(staticDir)) {
    problems.push(
      `Next.js static assets are missing at ${relativeToRepo(repoRoot, staticDir)}. Run "npm run build" at the repository root.`,
    );
  }
  if (!isDirectory(publicDir)) {
    problems.push(
      `Dashboard public assets are missing at ${relativeToRepo(repoRoot, publicDir)} (expected favicon and docs assets). Restore apps/web/public and rerun "npm run build".`,
    );
  }

  if (problems.length > 0) {
    throw new StageRuntimeError(
      `Cannot stage the desktop runtime:\n  - ${problems.join("\n  - ")}`,
    );
  }
  return { standaloneDir, staticDir, publicDir };
}

function skipBuildMetadata(sourcePath: string): boolean {
  return path.basename(sourcePath) !== ".DS_Store";
}

function replaceDirectory(source: string, destination: string): void {
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, dereference: true, filter: skipBuildMetadata });
}

/**
 * Find every `sharp` / `@img` package directory under the staged tree,
 * including nested `node_modules` (for example `node_modules/next/node_modules`).
 * Returns paths relative to `rootDir` in posix form, sorted for stable logs.
 */
export function findImageOptimizerPackages(rootDir: string): string[] {
  const found: string[] = [];
  const visit = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // Hidden directories (.bin, .cache, ...) are not package locations.
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      // Match by name before the directory check so symlinked packages are
      // pruned too; npm standalone output normally materializes real dirs.
      if (
        path.basename(dir) === "node_modules" &&
        (entry.name === "sharp" || entry.name === "@img")
      ) {
        found.push(toPosixPath(path.relative(rootDir, fullPath)));
        continue;
      }
      if (entry.isDirectory()) visit(fullPath);
    }
  };
  visit(rootDir);
  return found.sort();
}

/** Remove unused image optimizer packages from the staged runtime. */
export function pruneImageOptimizerPackages(stageDir: string): string[] {
  const targets = findImageOptimizerPackages(stageDir);
  for (const relativePath of targets) {
    rmSync(path.join(stageDir, ...relativePath.split("/")), { recursive: true, force: true });
  }
  return targets;
}

/**
 * Assert the staged tree has everything the Rust shell needs and nothing that
 * staging promises to prune.
 */
export function validateStagedRuntime(stageDir: string): void {
  const problems: string[] = [];
  for (const relativePath of REQUIRED_STAGED_FILES) {
    const fullPath = path.join(stageDir, ...relativePath.split("/"));
    if (!isFile(fullPath)) problems.push(`missing required file ${relativePath}`);
  }
  for (const relativePath of REQUIRED_STAGED_DIRECTORIES) {
    const fullPath = path.join(stageDir, ...relativePath.split("/"));
    if (!isDirectory(fullPath)) {
      problems.push(`missing required directory ${relativePath}`);
      continue;
    }
    if (relativePath !== "node_modules") {
      try {
        if (readdirSync(fullPath).length === 0)
          problems.push(`required directory is empty: ${relativePath}`);
      } catch {
        problems.push(`required directory is unreadable: ${relativePath}`);
      }
    }
  }
  for (const relativePath of findImageOptimizerPackages(stageDir)) {
    problems.push(`image optimizer package was not pruned: ${relativePath}`);
  }
  if (problems.length > 0) {
    throw new StageRuntimeError(
      `Staged desktop runtime at ${stageDir} is incomplete or invalid:\n  - ${problems.join("\n  - ")}`,
    );
  }
}

/**
 * Copy the Next standalone runtime into `src-tauri/resources/plexus`, overlay
 * `apps/web/.next/static` and `apps/web/public`, prune `sharp`/`@img`, and
 * validate the result.
 */
export function stageDesktopRuntime(options: StageRuntimeOptions): StageRuntimeResult {
  const repoRoot = path.resolve(options.repoRoot);
  const appDir = path.resolve(options.appDir);
  const stageDir = path.resolve(options.stageDir ?? path.join(appDir, DEFAULT_STAGE_DIR));
  const log = options.log ?? (() => undefined);
  const webDir = path.join(repoRoot, "apps", "web");

  const { standaloneDir, staticDir, publicDir } = resolveStandaloneInputs(repoRoot, webDir);

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  // 1. Monorepo-relative standalone tree (apps/web/server.js, minimal node_modules).
  cpSync(standaloneDir, stageDir, {
    recursive: true,
    dereference: true,
    filter: skipBuildMetadata,
  });

  // 2. `next build` leaves static/public out of `.next/standalone`; overlay the
  //    canonical assets so the staged server can serve CSS/JS chunks and public files.
  replaceDirectory(staticDir, path.join(stageDir, "apps", "web", ".next", "static"));
  replaceDirectory(publicDir, path.join(stageDir, "apps", "web", "public"));

  // 3. Drop the unused image optimizer native packages.
  const pruned = pruneImageOptimizerPackages(stageDir);

  // 4. Never leave a half-valid stage behind.
  validateStagedRuntime(stageDir);

  const summary = summarizeDirectory(stageDir);
  const relativeStage = relativeToRepo(repoRoot, stageDir);
  const prunedSummary =
    pruned.length > 0 ? `; pruned ${pruned.join(", ")}` : "; no sharp/@img packages found";
  log(
    `staged desktop runtime at ${relativeStage} (${summary.files} files, ${(summary.bytes / (1024 * 1024)).toFixed(1)} MB${prunedSummary})`,
  );

  return { stageDir, files: summary.files, bytes: summary.bytes, pruned };
}
