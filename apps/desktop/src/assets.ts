import { existsSync } from "node:fs";
import path from "node:path";

export const APP_ICON_FILE = "icon.png";

export interface TrayIconSpec {
  file: string;
  template: boolean;
}

export interface ResolveAssetsDirOptions {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
  moduleDir: string;
  exists?: (candidate: string) => boolean;
}

/**
 * Pick the menu-bar image style for the platform. macOS menu bar icons are
 * template images (monochrome + alpha); Windows and Linux use a color icon.
 */
export function trayIconForPlatform(platform: NodeJS.Platform): TrayIconSpec {
  if (platform === "darwin") return { file: "trayTemplate.png", template: true };
  return { file: "tray.png", template: false };
}

export function resolveAssetsDir(options: ResolveAssetsDirOptions): string {
  const candidates = options.isPackaged
    ? [
        path.join(options.resourcesPath, "assets"),
        path.join(options.appPath, "assets"),
        path.resolve(options.moduleDir, "..", "assets"),
      ]
    : [path.resolve(options.moduleDir, "..", "assets"), path.join(options.appPath, "assets")];
  const exists = options.exists ?? existsSync;
  return candidates.find((candidate) => exists(candidate)) ?? candidates[0];
}

export function resolveAppIconPath(assetsDir: string): string {
  return path.join(assetsDir, APP_ICON_FILE);
}
