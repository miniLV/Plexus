import { execFile } from "node:child_process";
import fs from "node:fs/promises";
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

/** A repo reference must be "owner/repo" (one or two segments). */
export function parseRepoRef(ref: string): RepoRef | null {
  const cleaned = ref.trim().replace(/^https?:\/\/github\.com\//, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [owner, repo] = segments;
  if (!owner || !repo) return null;
  return { owner, repo };
}

export function firstLine(value: unknown): string | undefined {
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
  const sha = firstLine(commit.sha);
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
