import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setupSandbox } from "./_setup.js";

const sandbox = await setupSandbox("pi");
const { adapters } = await import("../src/agents/adapters/index.js");
const { readNativeMcpFromAgent } = await import("../src/import/from-agents.js");
const { applyRulesToAgents } = await import("../src/rules/index.js");
const { AGENT_PATHS, PLEXUS_PATHS } = await import("../src/store/paths.js");
const { writePersonalRules } = await import("../src/store/rules.js");

afterAll(() => sandbox.cleanup());

const pi = AGENT_PATHS.pi;

beforeEach(async () => {
  await fs.rm(path.join(sandbox.home, ".pi"), { recursive: true, force: true });
  await fs.rm(PLEXUS_PATHS.root, { recursive: true, force: true });
});

describe("Pi adapter", () => {
  it("partial-writes mcpServers and preserves $schema and user-added servers", async () => {
    await fs.mkdir(path.dirname(pi.mcpPath), { recursive: true });
    await fs.writeFile(
      pi.mcpPath,
      JSON.stringify(
        {
          $schema: "https://pi.dev/schemas/mcp.schema.json",
          mcpServers: {
            "user-added": {
              command: "npx",
              args: ["-y", "user-tool"],
              enabled: false,
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const result = await adapters.pi.apply({
      agentId: "pi",
      mcp: [
        {
          id: "plexus-stdio",
          command: "node",
          args: ["./tool.js"],
          env: { FOO: "bar" },
          layer: "personal",
          enabledAgents: ["pi"],
        },
        {
          id: "plexus-http",
          command: "",
          url: "https://mcp.example.test",
          headers: { Authorization: "Bearer x" },
          layer: "personal",
          enabledAgents: ["pi"],
        },
      ],
      skills: [],
      skillSourcePaths: new Map(),
      syncStrategy: "symlink",
    });

    expect(result.errors).toEqual([]);
    expect(result.applied.mcp).toBe(2);

    const after = JSON.parse(await fs.readFile(pi.mcpPath, "utf8")) as {
      $schema?: string;
      mcpServers: Record<string, unknown>;
    };
    expect(after.$schema).toBe("https://pi.dev/schemas/mcp.schema.json");
    expect(after.mcpServers).toEqual({
      "user-added": {
        command: "npx",
        args: ["-y", "user-tool"],
        enabled: false,
      },
      "plexus-stdio": {
        command: "node",
        args: ["./tool.js"],
        env: { FOO: "bar" },
      },
      "plexus-http": {
        url: "https://mcp.example.test",
        headers: { Authorization: "Bearer x" },
      },
    });
  });

  it("links managed skills into ~/.pi/agent/skills", async () => {
    const skillSource = path.join(PLEXUS_PATHS.personal, "skills", "pi-skill");
    await fs.mkdir(skillSource, { recursive: true });
    await fs.writeFile(
      path.join(skillSource, "SKILL.md"),
      "---\nname: pi-skill\ndescription: Pi skill\n---\nPi skill body\n",
      "utf8",
    );

    const result = await adapters.pi.apply({
      agentId: "pi",
      mcp: [],
      skills: [
        {
          id: "pi-skill",
          name: "pi-skill",
          description: "Pi skill",
          body: "Pi skill body",
          layer: "personal",
          enabledAgents: ["pi"],
        },
      ],
      skillSourcePaths: new Map([["pi-skill", skillSource]]),
      syncStrategy: "symlink",
    });

    expect(result.errors).toEqual([]);
    expect(result.applied.skills).toBe(1);
    const dest = path.join(pi.skillsDir, "pi-skill");
    expect((await fs.lstat(dest)).isSymbolicLink()).toBe(true);
    expect(await fs.readlink(dest)).toBe(skillSource);
  });

  it("applies the shared rules baseline to ~/.pi/agent/AGENTS.md", async () => {
    await fs.mkdir(path.dirname(pi.mcpPath), { recursive: true });
    await writePersonalRules("Pi rules baseline");

    const [result] = await applyRulesToAgents(["pi"]);

    expect(result).toMatchObject({
      agent: "pi",
      applied: true,
      targetPath: path.join(sandbox.home, ".pi", "agent", "AGENTS.md"),
    });
    expect(await fs.readFile(path.join(sandbox.home, ".pi", "agent", "AGENTS.md"), "utf8")).toBe(
      "Pi rules baseline",
    );
  });
});

describe("Pi import", () => {
  it("reads native Pi mcp servers", async () => {
    await fs.mkdir(path.dirname(pi.mcpPath), { recursive: true });
    await fs.writeFile(
      pi.mcpPath,
      JSON.stringify(
        {
          $schema: "https://pi.dev/schemas/mcp.schema.json",
          mcpServers: {
            "local-tool": {
              command: "npx",
              args: ["-y", "tool"],
              env: { FOO: "bar" },
            },
            "remote-tool": {
              url: "https://mcp.example.test",
              headers: { Authorization: "Bearer y" },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const servers = await readNativeMcpFromAgent("pi");

    expect(servers.map((server) => server.id).sort()).toEqual(["local-tool", "remote-tool"]);
    expect(servers.find((server) => server.id === "local-tool")).toMatchObject({
      command: "npx",
      args: ["-y", "tool"],
      env: { FOO: "bar" },
    });
    expect(servers.find((server) => server.id === "remote-tool")).toMatchObject({
      url: "https://mcp.example.test",
      headers: { Authorization: "Bearer y" },
    });
  });
});
