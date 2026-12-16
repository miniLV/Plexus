import type { MenuItemConstructorOptions } from "electron";

export interface TrayRoute {
  id: string;
  label: string;
  path: string;
}

export interface TrayMenuActions {
  openRoute: (route: TrayRoute) => void;
  quit: () => void;
}

const OPEN_PLEXUS_ROUTE: TrayRoute = { id: "open", label: "Open Plexus", path: "/" };

/** Route opened on launch, dock activate, and second-instance focus. */
export const DEFAULT_TRAY_ROUTE: TrayRoute = OPEN_PLEXUS_ROUTE;

/** Routes reachable directly from the tray / menu bar menu. */
export const TRAY_ROUTES: readonly TrayRoute[] = [
  OPEN_PLEXUS_ROUTE,
  { id: "skills", label: "Skills", path: "/skills" },
  { id: "market", label: "Skill Market", path: "/market" },
  { id: "rules", label: "Rules", path: "/rules" },
  { id: "mcp", label: "MCP Servers", path: "/mcp" },
];

/** Resolve a dashboard route against the local Plexus server origin. */
export function plexusRouteUrl(baseUrl: string, routePath: string): string {
  const target = new URL(baseUrl);
  const route = new URL(routePath || "/", "http://plexus.invalid");
  target.pathname = route.pathname.startsWith("/") ? route.pathname : `/${route.pathname}`;
  target.search = route.search;
  target.hash = route.hash;
  return target.toString();
}

export function buildTrayMenuTemplate(
  routes: readonly TrayRoute[],
  actions: TrayMenuActions,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = routes.map((route) => ({
    id: route.id,
    label: route.label,
    click: () => actions.openRoute(route),
  }));
  items.push(
    { type: "separator" },
    { id: "quit", label: "Quit Plexus", click: () => actions.quit() },
  );
  return items;
}
