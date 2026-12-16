import { describe, expect, it } from "vitest";
import { decideNavigation, decideWindowOpen } from "../src/navigation.js";

const APP_BASE = "http://127.0.0.1:7777";

describe("decideNavigation", () => {
  it("allows in-app navigation on the Plexus origin", () => {
    expect(decideNavigation(`${APP_BASE}/skills`, APP_BASE)).toEqual({
      action: "allow",
      url: `${APP_BASE}/skills`,
    });
    expect(decideNavigation(`${APP_BASE}/agents/claude-code?tab=1`, APP_BASE).action).toBe("allow");
  });

  it("sends other http(s) origins and mailto links to the system browser", () => {
    expect(decideNavigation("https://github.com/miniLV/Plexus", APP_BASE)).toEqual({
      action: "external",
      url: "https://github.com/miniLV/Plexus",
    });
    expect(decideNavigation("http://example.com/docs", APP_BASE).action).toBe("external");
    expect(decideNavigation("mailto:hi@example.com", APP_BASE).action).toBe("external");
  });

  it("treats a different localhost port as external rather than in-app", () => {
    expect(decideNavigation("http://127.0.0.1:9999/", APP_BASE).action).toBe("external");
    expect(decideNavigation("http://localhost:7777/", APP_BASE).action).toBe("external");
  });

  it("denies non-web schemes such as file, javascript, and custom protocols", () => {
    expect(decideNavigation("file:///etc/passwd", APP_BASE).action).toBe("deny");
    expect(decideNavigation("javascript:alert(1)", APP_BASE).action).toBe("deny");
    expect(decideNavigation("plexus://open", APP_BASE).action).toBe("deny");
    expect(decideNavigation("not a url", APP_BASE).action).toBe("deny");
  });

  it("denies everything when the app base URL has not been established yet", () => {
    expect(decideNavigation(`${APP_BASE}/skills`, "").action).toBe("external");
    expect(decideNavigation("file:///etc/passwd", "").action).toBe("deny");
  });
});

describe("decideWindowOpen", () => {
  it("opens same-origin popups in the main window", () => {
    expect(decideWindowOpen(`${APP_BASE}/skills`, APP_BASE)).toEqual({
      action: "in-app",
      url: `${APP_BASE}/skills`,
    });
  });

  it("opens external websites in the system browser", () => {
    expect(decideWindowOpen("https://github.com/miniLV/Plexus", APP_BASE)).toEqual({
      action: "external",
      url: "https://github.com/miniLV/Plexus",
    });
    expect(decideWindowOpen("mailto:hi@example.com", APP_BASE).action).toBe("external");
  });

  it("denies unsafe or malformed targets", () => {
    expect(decideWindowOpen("file:///etc/passwd", APP_BASE).action).toBe("deny");
    expect(decideWindowOpen("javascript:alert(1)", APP_BASE).action).toBe("deny");
    expect(decideWindowOpen("::::", APP_BASE).action).toBe("deny");
  });
});
