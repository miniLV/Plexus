const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export type NavigationAction = "allow" | "external" | "deny";
export type WindowOpenAction = "in-app" | "external" | "deny";

export interface NavigationDecision {
  action: NavigationAction;
  url: string;
}

export interface WindowOpenDecision {
  action: WindowOpenAction;
  url: string;
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function appOrigin(appBaseUrl: string): string | null {
  const base = parseUrl(appBaseUrl);
  if (!base || (base.protocol !== "http:" && base.protocol !== "https:")) return null;
  return base.origin;
}

function decide(targetUrl: string, appBaseUrl: string): WindowOpenDecision {
  const target = parseUrl(targetUrl);
  if (!target) return { action: "deny", url: targetUrl };

  const origin = appOrigin(appBaseUrl);
  if (origin !== null && target.origin === origin) {
    return { action: "in-app", url: target.toString() };
  }
  if (EXTERNAL_PROTOCOLS.has(target.protocol)) {
    return { action: "external", url: target.toString() };
  }
  return { action: "deny", url: targetUrl };
}

/**
 * Policy for in-window navigations (`will-navigate`):
 * - same-origin Plexus pages are allowed;
 * - external http(s)/mailto links open in the system browser;
 * - everything else (file:, javascript:, custom schemes, malformed URLs) is denied.
 */
export function decideNavigation(targetUrl: string, appBaseUrl: string): NavigationDecision {
  const decision = decide(targetUrl, appBaseUrl);
  if (decision.action === "in-app") return { action: "allow", url: decision.url };
  if (decision.action === "external") return { action: "external", url: decision.url };
  return { action: "deny", url: decision.url };
}

/**
 * Policy for `window.open` / target=_blank requests:
 * - same-origin targets navigate the main Plexus window;
 * - external http(s)/mailto links open in the system browser;
 * - everything else is denied.
 */
export function decideWindowOpen(targetUrl: string, appBaseUrl: string): WindowOpenDecision {
  return decide(targetUrl, appBaseUrl);
}
