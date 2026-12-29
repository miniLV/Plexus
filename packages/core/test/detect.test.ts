import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "plexus-detect-"));
const bin = path.join(home, "bin");
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.PATH = bin;
process.env.PLEXUS_DETECT_CONFIG_ONLY = undefined;

const { detectAgents } = await import("../src/agents/detect.js");
const { listAgentCatalog } = await import("../src/agents/catalog.js");
const { instructionsForAgent } = await import("../src/agents/inspect.js");
const { AGENT_PATHS } = await import("../src/store/paths.js");

afterAll(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

/**
 * Write an executable CLI shim on PATH. Windows resolves commands through
 * PATHEXT, so the fixture must use `.cmd` there; POSIX needs an executable file
 * without an extension.
 */
async function writeCliShim(name: string): Promise<void> {
  await fs.mkdir(bin, { recursive: true });
  const isWindows = process.platform === "win32";
  const shim = path.join(bin, isWindows ? `${name}.cmd` : name);
  await fs.writeFile(shim, isWindows ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
  if (!isWindows) await fs.chmod(shim, 0o755);
}

describe("detectAgents", () => {
  it("detects Cursor from an installed CLI even before config files exist", async () => {
    await writeCliShim("cursor");

    const cursor = detectAgents().find((agent) => agent.id === "cursor");

    expect(cursor?.installed).toBe(true);
    await expect(fs.stat(path.join(home, ".cursor"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not treat Plexus-created skill directories as native installs", async () => {
    await fs.mkdir(path.join(home, ".qwen", "skills"), { recursive: true });

    const qwen = detectAgents().find((agent) => agent.id === "qwen-code");

    expect(qwen?.installed).toBe(false);
  });

  it("uses the Codex skills directory rather than legacy prompts", () => {
    expect(AGENT_PATHS.codex.skillsDir).toBe(path.join(home, ".codex", "skills"));
  });

  it("detects DeepSeek Harness from its ~/.dsh harness home even without the dsh CLI", async () => {
    await fs.mkdir(path.join(home, ".dsh"), { recursive: true });

    const deepseek = detectAgents().find((agent) => agent.id === "deepseek");

    expect(deepseek?.installed).toBe(true);
  });

  it("detects DeepSeek Harness from the dsh CLI before config files exist", async () => {
    await writeCliShim("dsh");

    const deepseek = detectAgents().find((agent) => agent.id === "deepseek");

    expect(deepseek?.installed).toBe(true);
  });

  it("uses ~/.dsh as the DeepSeek Harness home for skills and MCP", () => {
    expect(AGENT_PATHS.deepseek.skillsDir).toBe(path.join(home, ".dsh", "skills"));
    expect(AGENT_PATHS.deepseek.mcpPath).toBe(path.join(home, ".dsh", "mcp.json"));
  });

  it("maps DeepSeek Harness rules to ~/.dsh/AGENTS.md", () => {
    const [instruction] = instructionsForAgent("deepseek");
    expect(instruction?.abs).toBe(path.join(home, ".dsh", "AGENTS.md"));
    expect(instruction?.filename).toBe("AGENTS.md");
  });

  it("detects OpenCode from the opencode CLI before config files exist", async () => {
    await writeCliShim("opencode");

    const opencode = detectAgents().find((agent) => agent.id === "opencode");

    expect(opencode?.installed).toBe(true);
  });

  it("uses ~/.config/opencode as the OpenCode config root", () => {
    expect(AGENT_PATHS.opencode.skillsDir).toBe(path.join(home, ".config", "opencode", "skills"));
    expect(AGENT_PATHS.opencode.mcpPath).toBe(
      path.join(home, ".config", "opencode", "opencode.json"),
    );
  });

  it("detects Pi from the pi CLI before config files exist", async () => {
    await writeCliShim("pi");

    const pi = detectAgents().find((agent) => agent.id === "pi");

    expect(pi?.installed).toBe(true);
  });

  it("uses ~/.pi/agent for Pi MCP, skills, and rules", () => {
    const root = path.join(home, ".pi", "agent");
    expect(AGENT_PATHS.pi.mcpPath).toBe(path.join(root, "mcp.json"));
    expect(AGENT_PATHS.pi.skillsDir).toBe(path.join(root, "skills"));
    expect(instructionsForAgent("pi")[0]).toMatchObject({
      abs: path.join(root, "AGENTS.md"),
      filename: "AGENTS.md",
    });
  });
});

describe("listAgentCatalog", () => {
  it("does not mark manual presets installed from an empty root directory", async () => {
    await fs.mkdir(path.join(home, ".kiro"), { recursive: true });

    const kiro = listAgentCatalog().find((agent) => agent.id === "kiro");

    expect(kiro?.installed).toBe(false);
  });

  it("marks manual presets installed when a known config file exists", async () => {
    const mcpPath = path.join(home, ".kiro", "settings", "mcp.json");
    await fs.mkdir(path.dirname(mcpPath), { recursive: true });
    await fs.writeFile(mcpPath, "{}", "utf8");

    const kiro = listAgentCatalog().find((agent) => agent.id === "kiro");

    expect(kiro?.installed).toBe(true);
  });
});
