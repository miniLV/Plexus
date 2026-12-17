import { McpEditor } from "@/components/mcp-editor";
import { getServerLocale } from "@/lib/i18n-server";
import {
  AGENT_DISPLAY_NAMES,
  ALL_AGENTS,
  detectAgents,
  getEffectiveMcp,
} from "plexus-agent-config-core";

export const dynamic = "force-dynamic";

const COPY = {
  en: { title: "MCP Servers" },
  zh: { title: "MCP 服务" },
};

export default async function McpPage() {
  const locale = await getServerLocale();
  const copy = COPY[locale];
  const rows = await getEffectiveMcp();
  const detected = detectAgents();
  const installed = Object.fromEntries(detected.map((d) => [d.id, d.installed])) as Record<
    string,
    boolean
  >;
  const visibleAgents = ALL_AGENTS.filter((agent) => installed[agent]);

  return (
    <McpEditor
      title={copy.title}
      initial={rows}
      agents={visibleAgents}
      displayNames={AGENT_DISPLAY_NAMES}
      installed={installed}
    />
  );
}
