/**
 * Plexus core types.
 *
 * The data model is intentionally minimal for MVP:
 * - One central store under ~/.config/plexus/
 *   - team/        synced from a team git repo (read-only locally)
 *   - personal/    user's local additions (override / supplement team)
 *   - config.yaml  enable/disable + agent selection
 * - Each item (MCP server or skill) declares which agents it should publish to.
 * - Adapters know how to *apply* the merged store to each agent's native config.
 */

export type AgentId =
  | "claude-code"
  | "cursor"
  | "codex"
  | "gemini-cli"
  | "qwen-code"
  | "factory-droid"
  | "deepseek"
  | "opencode"
  | "pi";

export interface AgentDescriptor {
  id: AgentId;
  displayName: string;
  /** Root config directory (e.g. ~/.claude). */
  rootDir: string;
  /** Whether the agent appears to be installed on this machine. */
  installed: boolean;
  /** Resolved capabilities for the current platform. */
  capabilities: AgentCapabilities;
}

export interface AgentCapabilities {
  /** Does this agent support MCP servers natively? */
  mcp: boolean;
  /** Does this agent support skills (markdown bundles)? */
  skills: boolean;
  /** Native MCP config file format. */
  mcpFormat: "json" | "toml";
  /** Where the MCP config file lives. */
  mcpPath: string;
  /** Where the skills directory lives. */
  skillsDir: string;
  /**
   * Where the commands directory lives (agents that surface slash-command
   * bundles as files, e.g. OpenCode `~/.config/opencode/commands/`).
   */
  commandsDir?: string;
  /**
   * How exclusively does Plexus own the MCP file?
   *  - "exclusive": the file's only purpose is mcp config (e.g. ~/.cursor/mcp.json,
   *    ~/.factory/mcp.json). Plexus generates a canonical cache file and
   *    symlinks the agent's path to that cache. One source of truth.
   *  - "shared": the file holds many other unrelated keys (e.g.
   *    ~/.claude.json with auth/history/settings, or ~/.codex/config.toml with
   *    [profile]/[auth]/[mcp_servers]). Plexus does partial-write — only its
   *    own section is rewritten, every other key is preserved verbatim.
   * Defaults to "shared" when omitted.
   */
  mcpFileMode?: "exclusive" | "shared";
}

export interface MCPServerDef {
  /** Stable id, used as the key in mcpServers map. */
  id: string;
  /** MCP transport type for JSON-based agents, e.g. "http", "sse", or "stdio". */
  type?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  httpUrl?: string;
  headers?: Record<string, string>;
  /** Free-form description for the dashboard. */
  description?: string;
  /** Layer this item belongs to ("team" or "personal"). */
  layer: ConfigLayer;
  /** Subset of agents this item should publish to. */
  enabledAgents: AgentId[];
}

export type SkillSourceProvider = "github";

/**
 * Provenance for a skill installed from a tracked external source.
 *
 * Persisted in the sibling `.plexus.json` sidecar, never in `SKILL.md`
 * frontmatter, so agent-native skill files stay clean.
 */
export interface SkillSourceMetadata {
  provider: SkillSourceProvider;
  /** Repository reference, e.g. "owner/repo". */
  repo: string;
  /** Ref that was downloaded, e.g. the repository default branch. */
  ref?: string;
  /** Commit SHA resolved for `ref` at install time. */
  commit?: string;
  /** Path to the selected `SKILL.md` within the source repository. */
  path?: string;
  /** ISO-8601 timestamp of the last install/update into the Plexus store. */
  installedAt?: string;
  /** Deterministic fingerprint of the canonical bundle (sidecar excluded). */
  fingerprint: string;
}

/** Contents of the per-skill `.plexus.json` sidecar. */
export interface SkillSidecar {
  enabledAgents?: AgentId[];
  source?: SkillSourceMetadata;
}

export interface SkillDef {
  /** Stable id, also used as folder name. */
  id: string;
  /** Display name. */
  name: string;
  description?: string;
  /** Raw markdown body of SKILL.md (excluding frontmatter). */
  body: string;
  /** Optional frontmatter passthrough for adapter-specific fields. */
  frontmatter?: Record<string, unknown>;
  layer: ConfigLayer;
  enabledAgents: AgentId[];
  /** Optional provenance for skills installed from a tracked source. */
  source?: SkillSourceMetadata;
}

export interface RulesCanonicalStatus {
  exists: boolean;
  /** Effective layer: personal overrides team. */
  layer: ConfigLayer | null;
  path: string | null;
  content: string | null;
  updatedAt?: string;
}

export interface RulesTargetStatus {
  agent: AgentId;
  displayName: string;
  targetPath: string;
  installed: boolean;
  enabled: boolean;
  exists: boolean;
  isSymlink: boolean;
  linkTarget?: string;
  inSync: boolean;
}

export interface RulesStatus {
  canonical: RulesCanonicalStatus;
  agents: RulesTargetStatus[];
}

export interface RulesApplyResult {
  agent: AgentId;
  targetPath: string;
  applied: boolean;
  via?: "symlink" | "copy";
  skipped?: boolean;
  reason?: string;
  backedUp?: string;
  snapshotDir?: string | null;
  error?: string;
}

export interface RulesDetachResult {
  agent: AgentId;
  targetPath: string;
  detached: boolean;
  skipped?: boolean;
  reason?: string;
  snapshotDir?: string | null;
  error?: string;
}

export type ConfigLayer = "team" | "personal";

export interface PlexusConfig {
  /** Optional team repo URL (https://github.com/org/repo). */
  teamRepo?: string;
  /** Per-agent enable switch (user can disable an installed agent). */
  agents: Record<AgentId, boolean>;
  /** Sync strategy: symlink (preferred) or copy. */
  syncStrategy: "symlink" | "copy";
}

export interface SyncResult {
  agent: AgentId;
  applied: {
    mcp: number;
    skills: number;
  };
  warnings: string[];
  errors: string[];
}

export interface SyncReport {
  results: SyncResult[];
  startedAt: string;
  finishedAt: string;
}
