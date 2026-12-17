import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DEFAULT_STAGE_DIR } from "./packaging.js";

interface PackageManifest {
  name?: string;
  version?: string;
  description?: string;
  type?: string;
  license?: string;
  main?: string;
  bin?: string | Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface DependencyCopy {
  /** Forward-slash path relative to `node_modules` (e.g. `alpha/node_modules/gamma`). */
  target: string;
  /** Absolute source package directory. */
  source: string;
}

export interface CollectDependencyOptions {
  /** Package whose production dependencies should be collected. */
  packageDir: string;
  /** Root `node_modules` directory; dependencies outside it (workspace links) are skipped. */
  nodeModulesRoot: string;
}

function readManifest(filePath: string): PackageManifest {
  return JSON.parse(readFileSync(filePath, "utf8")) as PackageManifest;
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Runtime packages pruned from the staged bundle. Next.js only needs its
 * optional SWC platform binaries for `next build`/`next dev`; the desktop
 * runtime ships prebuilt `.next` output and starts it with `next start`
 * (Next's own `next-server.js.nft.json` trace does not include SWC). Dropping
 * them saves ~120 MB per artifact.
 */
function isPrunedRuntimePackage(packageName: string): boolean {
  return packageName.startsWith("@next/swc-");
}

/** Type declarations, source maps, and build metadata are not loaded at runtime. */
function shouldSkipBuildMetadataFile(filePath: string): boolean {
  const basename = path.basename(filePath);
  return (
    basename.endsWith(".map") ||
    basename.endsWith(".d.ts") ||
    basename.endsWith(".d.mts") ||
    basename.endsWith(".d.cts") ||
    basename.endsWith(".tsbuildinfo")
  );
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Node-style `node_modules` lookup without package `exports` restrictions. */
function resolvePackageDir(packageName: string, fromDir: string): string | null {
  let current = path.resolve(fromDir);
  while (true) {
    if (path.basename(current) !== "node_modules") {
      const candidate = path.join(current, "node_modules", ...packageName.split("/"));
      if (existsSync(path.join(candidate, "package.json"))) return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Walk the production dependency closure of `packageDir` and return the
 * packages that must be copied under the staged `node_modules` directory.
 *
 * Workspace/linked packages that resolve outside `nodeModulesRoot` are skipped:
 * the desktop runtime stages the CLI's workspace packages explicitly.
 */
export function collectProductionDependencyCopies(
  options: CollectDependencyOptions,
): DependencyCopy[] {
  const packageDir = path.resolve(options.packageDir);
  const nodeModulesRoot = safeRealpath(options.nodeModulesRoot);
  const result = new Map<string, string>();
  const seen = new Set<string>([packageDir]);

  const queue: Array<{ dir: string; manifest: PackageManifest }> = [
    { dir: packageDir, manifest: readManifest(path.join(packageDir, "package.json")) },
  ];

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const required = current.manifest.dependencies ?? {};
    const optional = current.manifest.optionalDependencies ?? {};
    const names = [
      ...Object.keys(required),
      ...Object.keys(optional).filter((name) => !(name in required)),
    ];

    for (const name of names) {
      if (isPrunedRuntimePackage(name)) continue;
      const resolved = resolvePackageDir(name, current.dir);
      if (!resolved) {
        if (name in required) {
          throw new Error(
            `Missing production dependency "${name}" required by ${current.dir}. Run "npm ci" at the repository root.`,
          );
        }
        continue;
      }

      const real = safeRealpath(resolved);
      // Linked/workspace packages live outside node_modules and are staged
      // separately (plexus-agent-config-core / plexus-agent-config-web).
      if (!isInside(nodeModulesRoot, real)) continue;
      if (seen.has(real)) continue;
      seen.add(real);

      const target = path.relative(nodeModulesRoot, real).split(path.sep).join("/");
      result.set(target, real);
      queue.push({ dir: real, manifest: readManifest(path.join(real, "package.json")) });
    }
  }

  return [...result.entries()].map(([target, source]) => ({ target, source }));
}

export interface StageRuntimeOptions {
  repoRoot: string;
  appDir: string;
  /** Defaults to `<appDir>/.packaging/resources/plexus`. */
  stageDir?: string;
  log?: (message: string) => void;
}

export interface StageRuntimeResult {
  stageDir: string;
  dependencies: number;
}

const NEXT_SKIPPED_ENTRIES = new Set([
  "cache",
  "types",
  "diagnostics",
  "trace",
  "trace-build",
  "dev",
  "standalone",
]);

const NEXT_RUNTIME_DIRS = new Set(["server", "static", "node_modules"]);

/**
 * Copy only what `next start` needs from `.next/`: top-level manifests plus
 * `server/` and `static/`. Build caches and type output are dropped.
 */
function copyNextBuild(sourceNext: string, destinationNext: string): void {
  mkdirSync(destinationNext, { recursive: true });
  for (const entry of readdirSync(sourceNext, { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || NEXT_SKIPPED_ENTRIES.has(entry.name)) continue;
    const source = path.join(sourceNext, entry.name);
    const destination = path.join(destinationNext, entry.name);
    if (entry.isDirectory()) {
      if (NEXT_RUNTIME_DIRS.has(entry.name)) {
        cpSync(source, destination, {
          recursive: true,
          filter: (sourcePath) => !shouldSkipBuildMetadataFile(sourcePath),
        });
      }
    } else if (entry.isFile() && !shouldSkipBuildMetadataFile(source)) {
      cpSync(source, destination);
    }
  }
}

function copyRuntimeManifest(cliManifest: PackageManifest, destination: string): void {
  const manifest = {
    name: cliManifest.name,
    version: cliManifest.version,
    description: cliManifest.description,
    type: cliManifest.type ?? "module",
    license: cliManifest.license,
    main: cliManifest.main,
    bin: cliManifest.bin,
    dependencies: cliManifest.dependencies,
  };
  writeFileSync(destination, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

/**
 * Build the self-contained Plexus runtime staged for packaging:
 *
 * ```text
 * <stageDir>/                         # becomes <resources>/plexus
 * ├── package.json                    # CLI manifest ("type": "module")
 * ├── dist/                           # built CLI: bin.js, start.js, skills.js
 * └── node_modules/
 *     ├── plexus-agent-config-core/   # built core workspace package
 *     ├── plexus-agent-config-web/    # built Next.js dashboard
 *     └── ...                         # CLI production dependency closure
 * ```
 *
 * The CLI resolves the dashboard through `plexus-agent-config-web`, which is
 * why the workspace packages are placed under `node_modules` rather than
 * rewriting compiled imports.
 */
export function stageDesktopRuntime(options: StageRuntimeOptions): StageRuntimeResult {
  const repoRoot = path.resolve(options.repoRoot);
  const appDir = path.resolve(options.appDir);
  const stageDir = path.resolve(options.stageDir ?? path.join(appDir, DEFAULT_STAGE_DIR));
  const log = options.log ?? (() => undefined);

  const cliDir = path.join(repoRoot, "packages", "cli");
  const coreDir = path.join(repoRoot, "packages", "core");
  const webDir = path.join(repoRoot, "apps", "web");

  const required: Array<{ label: string; file: string }> = [
    { label: "CLI manifest", file: path.join(cliDir, "package.json") },
    { label: "built CLI", file: path.join(cliDir, "dist", "bin.js") },
    { label: "core manifest", file: path.join(coreDir, "package.json") },
    { label: "built core", file: path.join(coreDir, "dist", "index.js") },
    { label: "web manifest", file: path.join(webDir, "package.json") },
    { label: "built dashboard", file: path.join(webDir, ".next", "BUILD_ID") },
  ];
  const missing = required
    .filter((entry) => !existsSync(entry.file))
    .map((entry) => `${entry.label} (${path.relative(repoRoot, entry.file)})`);
  if (missing.length > 0) {
    throw new Error(
      `Cannot stage the desktop runtime; missing build outputs: ${missing.join(", ")}. Run "npm run build" at the repository root first.`,
    );
  }

  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(path.join(stageDir, "node_modules"), { recursive: true });

  // CLI entry + manifest.
  cpSync(path.join(cliDir, "dist"), path.join(stageDir, "dist"), {
    recursive: true,
    filter: (sourcePath) => !shouldSkipBuildMetadataFile(sourcePath),
  });
  const cliManifest = readManifest(path.join(cliDir, "package.json"));
  copyRuntimeManifest(cliManifest, path.join(stageDir, "package.json"));

  // Workspace packages resolved as bare imports by the CLI/dashboard.
  const coreStage = path.join(stageDir, "node_modules", "plexus-agent-config-core");
  cpSync(path.join(coreDir, "dist"), path.join(coreStage, "dist"), {
    recursive: true,
    filter: (sourcePath) => !shouldSkipBuildMetadataFile(sourcePath),
  });
  cpSync(path.join(coreDir, "package.json"), path.join(coreStage, "package.json"));

  const webStage = path.join(stageDir, "node_modules", "plexus-agent-config-web");
  mkdirSync(webStage, { recursive: true });
  cpSync(path.join(webDir, "package.json"), path.join(webStage, "package.json"));
  if (existsSync(path.join(webDir, "next.config.mjs"))) {
    cpSync(path.join(webDir, "next.config.mjs"), path.join(webStage, "next.config.mjs"));
  }
  if (existsSync(path.join(webDir, "public"))) {
    cpSync(path.join(webDir, "public"), path.join(webStage, "public"), { recursive: true });
  }
  copyNextBuild(path.join(webDir, ".next"), path.join(webStage, ".next"));

  // CLI production dependency closure (Next.js, React, Radix, core deps, ...).
  const dependencies = collectProductionDependencyCopies({
    packageDir: cliDir,
    nodeModulesRoot: path.join(repoRoot, "node_modules"),
  });
  for (const { target, source } of dependencies) {
    const destination = path.join(stageDir, "node_modules", ...target.split("/"));
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(source, destination, {
      recursive: true,
      filter: (sourcePath) =>
        // Nested node_modules are staged explicitly as their own targets.
        path.basename(sourcePath) !== "node_modules" && !shouldSkipBuildMetadataFile(sourcePath),
    });
  }

  log(
    `staged runtime at ${path.relative(repoRoot, stageDir)} (${dependencies.length} runtime packages)`,
  );
  return { stageDir, dependencies: dependencies.length };
}
