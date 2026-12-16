import { describe, expect, it } from "vitest";
import { LOADING_PAGE_DATA_URL } from "../src/loading-page.js";

describe("LOADING_PAGE_DATA_URL", () => {
  it("is a self-contained HTML data URL with no scripts or remote resources", () => {
    expect(LOADING_PAGE_DATA_URL.startsWith("data:text/html")).toBe(true);
    const encoded = LOADING_PAGE_DATA_URL.slice(LOADING_PAGE_DATA_URL.indexOf(",") + 1);
    const html = decodeURIComponent(encoded);
    expect(html).toContain("Plexus");
    expect(html).toMatch(/Starting/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).toContain("Content-Security-Policy");
  });
});
