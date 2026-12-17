import { type Dirent, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Format a byte count for build logs (e.g. `84.4 MB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export interface DirectorySummary {
  files: number;
  bytes: number;
}

/** Count regular files and bytes under a directory without following symlinks. */
export function summarizeDirectory(rootDir: string): DirectorySummary {
  let files = 0;
  let bytes = 0;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        files += 1;
        try {
          bytes += statSync(fullPath).size;
        } catch {
          // A file that disappears mid-walk only affects reporting.
        }
      }
    }
  }
  return { files, bytes };
}

/** Convert a path to forward-slash form for logs and cross-platform messages. */
export function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}
