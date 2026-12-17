import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { githubGet, githubToken } from "./github.js";

const exec = promisify(execFile);

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface RepoMeta {
  full_name: string;
  name: string;
  description: string | null;
  default_branch: string;
}

interface CommitMeta {
  sha?: unknown;
}

/** Parse an "owner/repo" reference (optionally prefixed with the GitHub URL). */
export function parseRepoRef(ref: string): RepoRef | null {
  const cleaned = ref.trim().replace(/^https?:\/\/github\.com\//, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [owner, repo] = segments;
  if (!owner || !repo) return null;
  return { owner, repo };
}

/** Return a trimmed non-empty string, or undefined for any other value. */
export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function fetchRepoMeta(owner: string, repo: string): Promise<RepoMeta> {
  return githubGet<RepoMeta>(`/repos/${owner}/${repo}`);
}

/**
 * Resolve the commit SHA for a ref. Best-effort: when the API is unavailable
 * or rate-limited, returns undefined so the caller can still proceed.
 */
export async function resolveCommitSha(
  owner: string,
  repo: string,
  ref: string,
): Promise<string | undefined> {
  try {
    return await requireCommitSha(owner, repo, ref);
  } catch {
    return undefined;
  }
}

/** Resolve the commit SHA for a ref, throwing when it cannot be resolved. */
export async function requireCommitSha(owner: string, repo: string, ref: string): Promise<string> {
  const commit = await githubGet<CommitMeta>(
    `/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`,
  );
  const sha = nonEmptyString(commit.sha);
  if (!sha) {
    throw new Error(`GitHub returned no commit SHA for ${owner}/${repo}@${ref}`);
  }
  return sha;
}

export async function downloadRepoTarball(
  owner: string,
  repo: string,
  revision: string,
  dest: string,
): Promise<void> {
  const url = `https://codeload.github.com/${owner}/${repo}/tar.gz/${encodeURIComponent(revision)}`;
  const token = await githubToken();
  const headers: Record<string, string> = { "user-agent": "plexus-agent-config" };
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Failed to download ${owner}/${repo} tarball (${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(dest, buf);
}

/** Extract a GitHub source tarball into `dest`, stripping the top-level folder. */
export async function extractRepoArchive(tarball: string, dest: string): Promise<void> {
  await exec("tar", ["-xzf", tarball, "-C", dest, "--strip-components=1"]);
}

/** Raised when a path extracted from a downloaded repository escapes it. */
export class SkillSourcePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillSourcePathError";
  }
}

/** True when `candidate` is `root` or lexically inside it (both absolute paths). */
export function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/**
 * Resolve `candidate` and assert that its real path stays inside `rootDir`.
 *
 * Lexical checks alone are not enough for downloaded tarballs: an archive can
 * contain a symlinked parent directory, making `root/skills/demo/SKILL.md`
 * resolve to a file outside the extraction directory.
 */
export async function resolveContainedPath(
  rootDir: string,
  candidate: string,
  label: string,
): Promise<string> {
  const rootReal = await fs.realpath(rootDir);
  let resolved: string;
  try {
    resolved = await fs.realpath(candidate);
  } catch {
    throw new SkillSourcePathError(
      `Skill source path "${label}" could not be resolved inside the downloaded repository.`,
    );
  }
  if (!isPathInside(rootReal, resolved)) {
    throw new SkillSourcePathError(
      `Skill source path "${label}" resolves outside the downloaded repository.`,
    );
  }
  return resolved;
}

/**
 * Walk a selected skill bundle directory without following symlinks and assert
 * that every symlink resolves inside the downloaded repository root.
 *
 * `copySkillResources` copies sibling resources (including symlinks) into the
 * canonical store, so an escaping resource symlink must be rejected before any
 * write happens.
 */
export async function assertBundleContained(
  sourceDir: string,
  rootDir: string,
  label: string,
): Promise<void> {
  const rootReal = await fs.realpath(rootDir);
  const sourceReal = await fs.realpath(sourceDir).catch(() => undefined);
  if (!sourceReal || !isPathInside(rootReal, sourceReal)) {
    throw new SkillSourcePathError(
      `Bundle path "${label}" resolves outside the downloaded repository.`,
    );
  }

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".DS_Store") continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const relative = path.relative(rootReal, full).split(path.sep).join("/");
        let targetReal: string;
        try {
          targetReal = await fs.realpath(full);
        } catch {
          throw new SkillSourcePathError(
            `Bundle resource "${relative}" is a symlink that could not be resolved inside the downloaded repository.`,
          );
        }
        if (!isPathInside(rootReal, targetReal)) {
          throw new SkillSourcePathError(
            `Bundle resource "${relative}" resolves outside the downloaded repository.`,
          );
        }
      } else if (entry.isDirectory()) {
        await walk(full);
      }
    }
  }

  await walk(sourceReal);
}
