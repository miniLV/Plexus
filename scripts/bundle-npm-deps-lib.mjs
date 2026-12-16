/**
 * scripts/bundle-npm-deps-lib.mjs — pure helpers for scripts/bundle-npm-deps.mjs.
 *
 * Kept side-effect free so CLI import rewriting and bare-specifier detection
 * can be unit-tested without building or packing the monorepo.
 */

import { dirname, relative } from "node:path";

export const CORE_PACKAGE = "plexus-agent-config-core";

/**
 * Rewrite bare `plexus-agent-config-core` specifiers (single- or double-quoted,
 * static or dynamic imports) to the vendored relative path.
 */
export function rewriteBareCoreImports(source, replacement) {
  if (typeof source !== "string") throw new TypeError("source must be a string");
  if (typeof replacement !== "string" || replacement.length === 0) {
    throw new TypeError("replacement must be a non-empty string");
  }
  return source
    .replaceAll(`"${CORE_PACKAGE}"`, `"${replacement}"`)
    .replaceAll(`'${CORE_PACKAGE}'`, `'${replacement}'`);
}

/** True when compiled CLI JS still imports core as a bare package specifier. */
export function hasBareCoreImport(source) {
  if (typeof source !== "string") return false;
  return source.includes(`"${CORE_PACKAGE}"`) || source.includes(`'${CORE_PACKAGE}'`);
}

/**
 * Relative ESM specifier from a compiled CLI file to the vendored core entry.
 * Uses POSIX separators so the specifier works on every platform.
 */
export function vendoredCoreSpecifierFor(fromFile, vendorCoreEntry) {
  const specifier = relative(dirname(fromFile), vendorCoreEntry).replaceAll("\\", "/");
  return specifier.startsWith(".") ? specifier : `./${specifier}`;
}
