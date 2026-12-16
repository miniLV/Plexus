import { describe, expect, it, vi } from "vitest";
import {
  TRAY_ROUTES,
  type TrayRoute,
  buildTrayMenuTemplate,
  createTraySafely,
  plexusRouteUrl,
} from "../src/tray.js";

function menuLabels(template: ReturnType<typeof buildTrayMenuTemplate>): string[] {
  return template.flatMap((item) => (item.label ? [item.label] : []));
}

function findItem(
  template: ReturnType<typeof buildTrayMenuTemplate>,
  label: string,
): ReturnType<typeof buildTrayMenuTemplate>[number] {
  const item = template.find((candidate) => candidate.label === label);
  if (!item) throw new Error(`menu item not found: ${label}`);
  return item;
}

describe("TRAY_ROUTES", () => {
  it("exposes the required dashboard, skills, and market entries", () => {
    const paths = Object.fromEntries(TRAY_ROUTES.map((route) => [route.id, route.path]));
    expect(paths.open).toBe("/");
    expect(paths.skills).toBe("/skills");
    expect(paths.market).toBe("/market");
  });

  it("does not duplicate ids or routes", () => {
    expect(new Set(TRAY_ROUTES.map((route) => route.id)).size).toBe(TRAY_ROUTES.length);
    expect(new Set(TRAY_ROUTES.map((route) => route.path)).size).toBe(TRAY_ROUTES.length);
  });
});

describe("plexusRouteUrl", () => {
  it("joins a route onto the local server base URL", () => {
    expect(plexusRouteUrl("http://127.0.0.1:7777", "/")).toBe("http://127.0.0.1:7777/");
    expect(plexusRouteUrl("http://127.0.0.1:7777", "/skills")).toBe("http://127.0.0.1:7777/skills");
    expect(plexusRouteUrl("http://127.0.0.1:7780/", "/market")).toBe(
      "http://127.0.0.1:7780/market",
    );
  });

  it("drops stale query strings and hashes from the route", () => {
    expect(plexusRouteUrl("http://127.0.0.1:7777/?from=old#top", "/market?x=1#y")).toBe(
      "http://127.0.0.1:7777/market?x=1#y",
    );
  });
});

describe("buildTrayMenuTemplate", () => {
  it("lists Open Plexus, Skills, Skill Market, and Quit", () => {
    const template = buildTrayMenuTemplate(TRAY_ROUTES, {
      openRoute: vi.fn(),
      quit: vi.fn(),
    });
    const labels = menuLabels(template);
    expect(labels).toContain("Open Plexus");
    expect(labels).toContain("Skills");
    expect(labels).toContain("Skill Market");
    expect(labels).toContain("Quit Plexus");
  });

  it("opens the route matching each tray entry", () => {
    const opened: TrayRoute[] = [];
    const template = buildTrayMenuTemplate(TRAY_ROUTES, {
      openRoute: (route) => opened.push(route),
      quit: vi.fn(),
    });

    for (const route of TRAY_ROUTES) {
      const item = findItem(template, route.label);
      item.click?.({} as never, undefined, {} as never);
    }

    expect(opened.map((route) => route.path)).toEqual(TRAY_ROUTES.map((route) => route.path));
  });

  it("quits from the Quit menu item after a separator", () => {
    const quit = vi.fn();
    const template = buildTrayMenuTemplate(TRAY_ROUTES, { openRoute: vi.fn(), quit });
    const quitIndex = template.findIndex((item) => item.label === "Quit Plexus");
    expect(quitIndex).toBeGreaterThan(0);
    expect(template[quitIndex - 1]?.type).toBe("separator");

    findItem(template, "Quit Plexus").click?.({} as never, undefined, {} as never);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("supports a custom route list without changing menu behavior", () => {
    const openRoute = vi.fn();
    const template = buildTrayMenuTemplate([{ id: "rules", label: "Rules", path: "/rules" }], {
      openRoute,
      quit: vi.fn(),
    });
    findItem(template, "Rules").click?.({} as never, undefined, {} as never);
    expect(openRoute).toHaveBeenCalledWith({ id: "rules", label: "Rules", path: "/rules" });
  });
});

describe("createTraySafely", () => {
  it("returns the created tray when the host supports it", () => {
    const onError = vi.fn();
    const tray = { id: "tray" };

    expect(createTraySafely(() => tray, onError)).toBe(tray);
    expect(onError).not.toHaveBeenCalled();
  });

  it("degrades to no tray when tray creation throws on a headless/unsupported host", () => {
    const onError = vi.fn();
    const failure = new Error("tray host unavailable");

    const result = createTraySafely<{ id: string }>(() => {
      throw failure;
    }, onError);

    // The window/dashboard must still start when the native tray cannot.
    expect(result).toBeNull();
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
