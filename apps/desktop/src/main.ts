import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";
import { resolveAppIconPath, resolveAssetsDir, trayIconForPlatform } from "./assets.js";
import { LOADING_PAGE_DATA_URL } from "./loading-page.js";
import { decideNavigation, decideWindowOpen } from "./navigation.js";
import {
  APP_NAME,
  DEFAULT_HOST,
  resolveDesktopLaunchConfig,
  resolveDesktopUserDataDir,
} from "./runtime.js";
import { DashboardServer, type RunningServer } from "./server.js";
import {
  DEFAULT_TRAY_ROUTE,
  TRAY_ROUTES,
  type TrayRoute,
  buildTrayMenuTemplate,
  createTraySafely,
  plexusRouteUrl,
} from "./tray.js";

// Electron's ESM loader exposes the API object as the default export; named
// imports from "electron" are empty at runtime in the main process.
const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, shell } = electron;

type BrowserWindowInstance = InstanceType<typeof BrowserWindow>;
type TrayInstance = InstanceType<typeof Tray>;

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function logError(...args: unknown[]): void {
  try {
    console.error("[plexus]", ...args);
  } catch {
    // No console attached (e.g. launched from Finder); nothing else to do.
  }
}

app.setName(APP_NAME);

// Keep the Chromium profile under ~/.config/plexus/ (the only Plexus-owned
// config root) and prepare the directory before Electron writes to it.
try {
  const userDataDir = resolveDesktopUserDataDir(os.homedir());
  mkdirSync(userDataDir, { recursive: true });
  app.setPath("userData", userDataDir);
} catch (error) {
  logError("could not prepare the desktop profile directory; using Electron defaults:", error);
}

if (!app.requestSingleInstanceLock()) {
  // Another Plexus desktop instance owns the app-level server; focus it there.
  app.quit();
} else {
  void runApplication();
}

async function runApplication(): Promise<void> {
  await app.whenReady();

  const assetsDir = resolveAssetsDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    moduleDir,
  });
  const appIconPath = resolveAppIconPath(assetsDir);
  if (process.platform === "darwin" && app.dock) {
    try {
      app.dock.setIcon(appIconPath);
    } catch {
      // A packaged app uses its bundle icon; dev falls back gracefully.
    }
  }

  const {
    preferredPort,
    mode: launchMode,
    nodeBin,
  } = resolveDesktopLaunchConfig(process.argv, process.env, { isPackaged: app.isPackaged });

  const server = new DashboardServer({
    preferredPort,
    host: DEFAULT_HOST,
    mode: launchMode,
    nodeBin,
    // Packaged builds run the self-contained CLI + dashboard copied into
    // `<resources>/plexus`; development builds resolve the workspace package.
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    onLog: (chunk) => {
      try {
        process.stdout.write(chunk);
      } catch {
        // No console attached.
      }
    },
  });

  let mainWindow: BrowserWindowInstance | null = null;
  let tray: TrayInstance | null = null;
  let appBaseUrl = "";
  let isQuitting = false;
  let cleanupDone = false;
  let cleanupPromise: Promise<void> | null = null;
  let failureReported = false;
  let routeQueue: Promise<void> = Promise.resolve();
  // Incremented whenever the user closes/hides the window, so an in-flight
  // route load does not pop the window back open after the user hid it.
  let hideGeneration = 0;

  function cleanup(): Promise<void> {
    if (!cleanupPromise) {
      cleanupPromise = server.stop().catch((error) => {
        logError("failed to stop the dashboard server:", error);
      });
    }
    return cleanupPromise;
  }

  async function shutdown(): Promise<void> {
    try {
      await cleanup();
    } finally {
      cleanupDone = true;
    }
  }

  function attachWindowPolicy(win: BrowserWindowInstance): void {
    const { webContents } = win;

    webContents.setWindowOpenHandler(({ url }) => {
      const decision = decideWindowOpen(url, appBaseUrl);
      if (decision.action === "external") {
        void shell.openExternal(decision.url);
      } else if (decision.action === "in-app") {
        void win.loadURL(decision.url);
      }
      return { action: "deny" };
    });

    webContents.on("will-navigate", (event) => {
      const decision = decideNavigation(event.url, appBaseUrl);
      if (decision.action === "allow") return;
      event.preventDefault();
      if (decision.action === "external") {
        void shell.openExternal(decision.url);
      }
    });
  }

  function createWindow(): BrowserWindowInstance {
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 940,
      minHeight: 640,
      show: false,
      title: APP_NAME,
      backgroundColor: "#1a1a17",
      icon: appIconPath,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.on("close", (event) => {
      if (!isQuitting) {
        // Closing the window keeps Plexus reachable from the tray.
        event.preventDefault();
        hideGeneration += 1;
        win.hide();
      }
    });
    win.on("hide", () => {
      hideGeneration += 1;
    });
    win.on("closed", () => {
      if (mainWindow === win) mainWindow = null;
    });

    attachWindowPolicy(win);
    void win.loadURL(LOADING_PAGE_DATA_URL).catch(() => undefined);
    return win;
  }

  function ensureWindow(): BrowserWindowInstance {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    mainWindow = createWindow();
    mainWindow.show();
    return mainWindow;
  }

  function showWindow(): void {
    const win = mainWindow;
    if (!win || win.isDestroyed()) {
      openRoute(DEFAULT_TRAY_ROUTE);
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus();
  }

  function reportFailure(error: unknown): void {
    if (failureReported) return;
    failureReported = true;
    isQuitting = true;
    const message = error instanceof Error ? error.message : String(error);
    logError("could not start the Plexus dashboard:", message);
    try {
      dialog.showErrorBox("Plexus could not start", message);
    } catch {
      // Dialog is best-effort (e.g. headless test runs).
    }
    void shutdown().finally(() => {
      app.quit();
    });
  }

  async function performOpenRoute(route: TrayRoute): Promise<void> {
    if (isQuitting) return;

    let running: RunningServer;
    try {
      running = await server.ensure();
    } catch (error) {
      if (!isQuitting) reportFailure(error);
      return;
    }
    if (isQuitting) return;

    appBaseUrl = running.url;
    const targetUrl = plexusRouteUrl(running.url, route.path);
    const win = ensureWindow();
    const hiddenBeforeLoad = hideGeneration;
    const visibleBeforeLoad = win.isVisible();
    try {
      if (win.webContents.getURL() !== targetUrl) {
        await win.loadURL(targetUrl);
      }
    } catch (error) {
      // Closing/hiding the loading window aborts the pending navigation; that
      // is a user action, not a failed dashboard server. Give the close/hide
      // events a moment to settle before deciding it was a real load failure.
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (
        isQuitting ||
        win.isDestroyed() ||
        mainWindow !== win ||
        hideGeneration !== hiddenBeforeLoad ||
        (visibleBeforeLoad && !win.isVisible())
      ) {
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      reportFailure(new Error(`Could not load the Plexus dashboard at ${targetUrl}: ${detail}`));
      return;
    }
    if (isQuitting || win.isDestroyed() || mainWindow !== win) return;
    // Respect a close/hide that happened while the page was loading.
    if (hideGeneration !== hiddenBeforeLoad) return;

    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus();
  }

  function openRoute(route: TrayRoute): void {
    routeQueue = routeQueue.then(async () => {
      try {
        await performOpenRoute(route);
      } catch (error) {
        if (!isQuitting) reportFailure(error);
      }
    });
  }

  function createTray(): void {
    tray = createTraySafely(
      () => {
        const iconSpec = trayIconForPlatform(process.platform);
        let image = nativeImage.createFromPath(path.join(assetsDir, iconSpec.file));
        if (image.isEmpty()) {
          logError(`tray icon is missing or unreadable: ${iconSpec.file}`);
          image = nativeImage.createFromPath(path.join(assetsDir, "tray.png"));
        }
        if (image.isEmpty()) {
          logError("no readable tray icon found; continuing without a tray icon");
          return null;
        }
        if (iconSpec.template) image.setTemplateImage(true);

        const created = new Tray(image);
        created.setToolTip(APP_NAME);
        created.setContextMenu(
          Menu.buildFromTemplate(
            buildTrayMenuTemplate(TRAY_ROUTES, {
              openRoute: (route) => openRoute(route),
              quit: () => app.quit(),
            }),
          ),
        );
        return created;
      },
      (error) => {
        // Headless/CI hosts may not have a tray or AppIndicator. The window and
        // dashboard remain usable; the smoke test covers hide-to-tray + quit.
        logError("could not create tray icon; continuing without one:", error);
      },
    );
  }

  app.on("second-instance", () => {
    showWindow();
  });

  app.on("activate", () => {
    showWindow();
  });

  app.on("window-all-closed", () => {
    // Stay alive in the tray on every platform; Quit exits explicitly.
  });

  app.on("before-quit", (event) => {
    isQuitting = true;
    if (cleanupDone) return;
    event.preventDefault();
    void shutdown().finally(() => {
      app.quit();
    });
  });

  app.on("will-quit", () => {
    tray?.destroy();
    tray = null;
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      app.quit();
    });
  }

  createTray();
  openRoute(DEFAULT_TRAY_ROUTE);
}
