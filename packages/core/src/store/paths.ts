import os from "node:os";
import path from "node:path";
import type { AgentCapabilities, AgentId } from "../types.js";

const home = os.homedir();
const platform = process.platform;

/** Where Plexus stores its central source of truth. */
export const PLEXUS_ROOT = path.join(home, ".config", "plexus");

export const PLEXUS_PATHS = {
  root: PLEXUS_ROOT,
  team: path.join(PLEXUS_ROOT, "team"),
  personal: path.join(PLEXUS_ROOT, "personal"),
  config: path.join(PLEXUS_ROOT, "config.yaml"),
  mcpDirRel: "mcp",
  skillsDirRel: "skills",
  /** Plexus-owned canonical generated MCP files, symlinked from agent paths. */
  mcpCache: path.join(PLEXUS_ROOT, ".cache", "mcp"),
  /** Plexus-owned canonical generated command files, symlinked from agent paths. */
  commandsCache: path.join(PLEXUS_ROOT, ".cache", "commands"),
  /** Timestamped snapshots of agent native configs taken before each sync. */
  backups: path.join(PLEXUS_ROOT, "backups"),
};

/** Per-agent native config locations. */
export const AGENT_PATHS: Record<AgentId, AgentCapabilities> = {
  "claude-code": {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    // Claude Code stores user-scope MCPs in `~/.claude.json` (alongside many
    // other client state keys). NOT to be confused with Claude *Desktop*
    // which uses `~/Library/Application Support/Claude/claude_desktop_config.json`.
    mcpPath: path.join(home, ".claude.json"),
    skillsDir: path.join(home, ".claude", "skills"),
    // ~/.claude.json carries auth, history, settings, etc. — never replace
    // the whole file; only rewrite the mcpServers section.
    mcpFileMode: "shared",
  },
  cursor: {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    mcpPath: path.join(home, ".cursor", "mcp.json"),
    skillsDir: path.join(home, ".cursor", "skills"),
    // ~/.cursor/mcp.json is exclusively for MCP — safe to fully own via
    // a symlink to the Plexus canonical cache.
    mcpFileMode: "exclusive",
  },
  codex: {
    mcp: true,
    skills: true,
    mcpFormat: "toml",
    mcpPath: path.join(home, ".codex", "config.toml"),
    skillsDir: path.join(home, ".codex", "skills"),
    // config.toml has [profile], [auth], [mcp_servers], ... — partial-write.
    mcpFileMode: "shared",
  },
  "gemini-cli": {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    mcpPath: path.join(home, ".gemini", "settings.json"),
    skillsDir: path.join(home, ".gemini", "skills"),
    // settings.json also carries model/UI/privacy fields — partial-write.
    mcpFileMode: "shared",
  },
  "qwen-code": {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    mcpPath: path.join(home, ".qwen", "settings.json"),
    skillsDir: path.join(home, ".qwen", "skills"),
    // settings.json also carries model/UI/privacy fields — partial-write.
    mcpFileMode: "shared",
  },
  "factory-droid": {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    mcpPath: path.join(home, ".factory", "mcp.json"),
    skillsDir: path.join(home, ".factory", "skills"),
    // Plexus can fully own this file.
    mcpFileMode: "exclusive",
  },
  deepseek: {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    // DeepSeek Harness (dsh) keeps its harness home at ~/.dsh. Its MCP is
    // currently configured via cordis plugin layers, but the ecosystem
    // persists server definitions at ~/.dsh/mcp.json — partial-write to be
    // safe while dsh is still in developer preview.
    mcpPath: path.join(home, ".dsh", "mcp.json"),
    skillsDir: path.join(home, ".dsh", "skills"),
    mcpFileMode: "shared",
  },
  opencode: {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    // OpenCode keeps its global config at ~/.config/opencode/opencode.json.
    // MCP servers live under the `mcp` key there (not `mcpServers`), so it
    // needs a dedicated adapter; the file also holds model/permission/etc.
    // keys, so it is partial-write.
    mcpPath: path.join(home, ".config", "opencode", "opencode.json"),
    skillsDir: path.join(home, ".config", "opencode", "skills"),
    // Codex-style slash-command skills (disable-model-invocation) are
    // projected here as `/commands` instead of auto-invoked skills.
    commandsDir: path.join(home, ".config", "opencode", "commands"),
    mcpFileMode: "shared",
  },
  pi: {
    mcp: true,
    skills: true,
    mcpFormat: "json",
    // Pi's user-level agent directory defaults to ~/.pi/agent. Its mcp.json
    // uses the standard mcpServers shape but may also carry $schema, so
    // partial-write instead of replacing the file.
    mcpPath: path.join(home, ".pi", "agent", "mcp.json"),
    skillsDir: path.join(home, ".pi", "agent", "skills"),
    mcpFileMode: "shared",
  },
};

export const AGENT_DISPLAY_NAMES: Record<AgentId, string> = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  "gemini-cli": "Gemini CLI",
  "qwen-code": "Qwen Code",
  "factory-droid": "Factory Droid",
  deepseek: "DeepSeek Harness",
  opencode: "OpenCode",
  pi: "Pi",
};

/** Root directory we use to "detect" each agent. */
export const AGENT_ROOTS: Record<AgentId, string> = {
  "claude-code": path.join(home, ".claude"),
  cursor: path.join(home, ".cursor"),
  codex: path.join(home, ".codex"),
  "gemini-cli": path.join(home, ".gemini"),
  "qwen-code": path.join(home, ".qwen"),
  "factory-droid": path.join(home, ".factory"),
  deepseek: path.join(home, ".dsh"),
  opencode: path.join(home, ".config", "opencode"),
  pi: path.join(home, ".pi", "agent"),
};

export const ALL_AGENTS: AgentId[] = [
  "claude-code",
  "cursor",
  "codex",
  "gemini-cli",
  "qwen-code",
  "factory-droid",
  "deepseek",
  "opencode",
  "pi",
];
