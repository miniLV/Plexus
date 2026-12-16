#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CORE_PACKAGE,
  hasBareCoreImport,
  rewriteBareCoreImports,
  vendoredCoreSpecifierFor,
} from "./bundle-npm-deps-lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PACKAGE_JSON = resolve(ROOT, "packages/cli/package.json");
const CLI_PACKAGE_BACKUP = resolve(ROOT, "packages/cli/package.json.prepack-backup");
const CLI_DIST_DIR = resolve(ROOT, "packages/cli/dist");
const CLI_DIST_BACKUP_DIR = resolve(ROOT, "packages/cli/dist.prepack-backup");
const LEGACY_CLI_DIST_BIN_BACKUP = resolve(ROOT, "packages/cli/bin.js.prepack-backup");
const CLI_VENDOR = resolve(ROOT, "packages/cli/vendor");
const WEB_PACKAGE = "plexus-agent-config-web";
const CORE_DEST = resolve(CLI_VENDOR, CORE_PACKAGE);
const WEB_DEST = resolve(CLI_VENDOR, WEB_PACKAGE);
const VENDORED_CORE_ENTRY = resolve(CORE_DEST, "dist", "index.js");
const NEXT_ROOT_FILES = [
  "app-path-routes-manifest.json",
  "BUILD_ID",
  "build-manifest.json",
  "export-marker.json",
  "images-manifest.json",
  "next-minimal-server.js.nft.json",
  "next-server.js.nft.json",
  "package.json",
  "prerender-manifest.json",
  "react-loadable-manifest.json",
  "required-server-files.js",
  "required-server-files.json",
  "routes-manifest.json",
];

function clean() {
  rmSync(CLI_VENDOR, { recursive: true, force: true });
  if (existsSync(CLI_DIST_BACKUP_DIR)) {
    rmSync(CLI_DIST_DIR, { recursive: true, force: true });
    cpSync(CLI_DIST_BACKUP_DIR, CLI_DIST_DIR, { recursive: true });
    rmSync(CLI_DIST_BACKUP_DIR, { recursive: true, force: true });
  }
  // Recover from an interrupted pack produced by the older single-file backup.
  if (existsSync(LEGACY_CLI_DIST_BIN_BACKUP)) {
    mkdirSync(CLI_DIST_DIR, { recursive: true });
    cpSync(LEGACY_CLI_DIST_BIN_BACKUP, resolve(CLI_DIST_DIR, "bin.js"));
    rmSync(LEGACY_CLI_DIST_BIN_BACKUP, { force: true });
  }
  if (existsSync(CLI_PACKAGE_BACKUP)) {
    cpSync(CLI_PACKAGE_BACKUP, CLI_PACKAGE_JSON);
    rmSync(CLI_PACKAGE_BACKUP, { force: true });
  }
}

function copyJson(src, dest, transform) {
  const json = JSON.parse(readFileSync(src, "utf8"));
  writeFileSync(dest, `${JSON.stringify(transform(json), null, 2)}\n`, "utf8");
}

function requireDir(path, hint) {
  if (!existsSync(path)) {
    throw new Error(`${hint} is missing: ${path}`);
  }
}

function copyCorePackage(dest) {
  mkdirSync(dest, { recursive: true });
  copyJson(resolve(ROOT, "packages/core/package.json"), resolve(dest, "package.json"), (pkg) => ({
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    type: pkg.type,
    license: pkg.license,
    homepage: pkg.homepage,
    repository: pkg.repository,
    bugs: pkg.bugs,
    main: pkg.main,
    types: pkg.types,
    exports: pkg.exports,
    dependencies: pkg.dependencies,
  }));
  cpSync(coreDist, resolve(dest, "dist"), { recursive: true });
}

function listJsFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(fullPath));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(fullPath);
  }
  return files.sort();
}

/**
 * Rewrite bare `plexus-agent-config-core` imports in every compiled CLI module
 * (bin.js, skills.js, and any future split), backing up dist/ so postpack can
 * restore it. The published tarball only ships `dist/` + vendored packages.
 */
function rewriteCliCoreImports() {
  rmSync(CLI_DIST_BACKUP_DIR, { recursive: true, force: true });
  cpSync(CLI_DIST_DIR, CLI_DIST_BACKUP_DIR, { recursive: true });

  let rewritten = 0;
  for (const file of listJsFiles(CLI_DIST_DIR)) {
    const source = readFileSync(file, "utf8");
    if (!hasBareCoreImport(source)) continue;
    const replacement = vendoredCoreSpecifierFor(file, VENDORED_CORE_ENTRY);
    writeFileSync(file, rewriteBareCoreImports(source, replacement), "utf8");
    rewritten += 1;
  }
  if (rewritten === 0) {
    throw new Error(
      `expected at least one compiled CLI file to import ${CORE_PACKAGE}; run npm run build:cli first`,
    );
  }
  return rewritten;
}

function writePublishManifest() {
  cpSync(CLI_PACKAGE_JSON, CLI_PACKAGE_BACKUP);
  const pkg = JSON.parse(readFileSync(CLI_PACKAGE_JSON, "utf8"));
  pkg.bundledDependencies = undefined;
  pkg.devDependencies = undefined;
  pkg.files = ["dist/**/*", "vendor/**/*", "package.json"];
  writeFileSync(CLI_PACKAGE_JSON, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
}

if (process.argv.includes("--clean")) {
  clean();
  process.exit(0);
}

const coreDist = resolve(ROOT, "packages/core/dist");
const webNext = resolve(ROOT, "apps/web/.next");
const webPublic = resolve(ROOT, "apps/web/public");
requireDir(CLI_DIST_DIR, "Run npm run build:cli before packing");
requireDir(coreDist, "Run npm run build:core before packing");
requireDir(webNext, "Run npm run build -w plexus-agent-config-web before packing");

clean();
mkdirSync(CORE_DEST, { recursive: true });
mkdirSync(WEB_DEST, { recursive: true });

copyCorePackage(CORE_DEST);

copyJson(resolve(ROOT, "apps/web/package.json"), resolve(WEB_DEST, "package.json"), (pkg) => {
  const { "plexus-agent-config-core": _core, ...dependencies } = pkg.dependencies;
  return {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    license: pkg.license,
    homepage: pkg.homepage,
    repository: pkg.repository,
    bugs: pkg.bugs,
    scripts: {
      start: pkg.scripts.start,
    },
    dependencies,
  };
});
const bundledNext = resolve(WEB_DEST, ".next");
mkdirSync(bundledNext, { recursive: true });
for (const file of NEXT_ROOT_FILES) {
  const src = resolve(webNext, file);
  if (existsSync(src)) {
    cpSync(src, resolve(bundledNext, file));
  }
}
cpSync(resolve(webNext, "server"), resolve(bundledNext, "server"), { recursive: true });
cpSync(resolve(webNext, "static"), resolve(bundledNext, "static"), { recursive: true });
cpSync(resolve(ROOT, "apps/web/next.config.mjs"), resolve(WEB_DEST, "next.config.mjs"));
if (existsSync(webPublic)) {
  cpSync(webPublic, resolve(WEB_DEST, "public"), { recursive: true });
}
copyCorePackage(resolve(WEB_DEST, "node_modules", CORE_PACKAGE));
rewriteCliCoreImports();
writePublishManifest();
