import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  hasBareCoreImport,
  rewriteBareCoreImports,
  vendoredCoreSpecifierFor,
} from "./bundle-npm-deps-lib.mjs";

const VENDOR_SPECIFIER = "../vendor/plexus-agent-config-core/dist/index.js";

describe("rewriteBareCoreImports", () => {
  it("rewrites static and dynamic bare core imports in double and single quotes", () => {
    const source = [
      'import { runSync } from "plexus-agent-config-core";',
      "import { writeSkill } from 'plexus-agent-config-core';",
      'const mod = await import("plexus-agent-config-core");',
      'export * from "./skills.js";',
    ].join("\n");
    const rewritten = rewriteBareCoreImports(source, VENDOR_SPECIFIER);
    expect(rewritten).toBe(
      [
        `import { runSync } from "${VENDOR_SPECIFIER}";`,
        `import { writeSkill } from '${VENDOR_SPECIFIER}';`,
        `const mod = await import("${VENDOR_SPECIFIER}");`,
        'export * from "./skills.js";',
      ].join("\n"),
    );
    expect(hasBareCoreImport(rewritten)).toBe(false);
  });

  it("does not touch longer package names or already rewritten imports", () => {
    const source = [
      'import x from "plexus-agent-config-core-extra";',
      `import y from "${VENDOR_SPECIFIER}";`,
    ].join("\n");
    expect(rewriteBareCoreImports(source, VENDOR_SPECIFIER)).toBe(source);
    expect(hasBareCoreImport(source)).toBe(false);
  });

  it("detects bare core imports in either quote style", () => {
    expect(hasBareCoreImport('import x from "plexus-agent-config-core";')).toBe(true);
    expect(hasBareCoreImport("import x from 'plexus-agent-config-core';")).toBe(true);
    expect(hasBareCoreImport("import x from './skills.js';")).toBe(false);
    expect(hasBareCoreImport("")).toBe(false);
  });

  it("rejects invalid replacement targets", () => {
    expect(() => rewriteBareCoreImports("x", "")).toThrow(/replacement/i);
    expect(() => rewriteBareCoreImports("x", null)).toThrow(/replacement/i);
  });
});

describe("vendoredCoreSpecifierFor", () => {
  it("builds a POSIX relative specifier from any CLI dist depth", () => {
    const vendorEntry = resolve("packages/cli/vendor/plexus-agent-config-core/dist/index.js");
    expect(vendoredCoreSpecifierFor(resolve("packages/cli/dist/skills.js"), vendorEntry)).toBe(
      "../vendor/plexus-agent-config-core/dist/index.js",
    );
    expect(
      vendoredCoreSpecifierFor(resolve("packages/cli/dist/nested/skills.js"), vendorEntry),
    ).toBe("../../vendor/plexus-agent-config-core/dist/index.js");
  });
});
