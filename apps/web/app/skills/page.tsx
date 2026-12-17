import { SkillsEditor } from "@/components/skills-editor";
import { getServerLocale } from "@/lib/i18n-server";
import {
  AGENT_DISPLAY_NAMES,
  ALL_AGENTS,
  detectAgents,
  getEffectiveSkills,
} from "plexus-agent-config-core";

export const dynamic = "force-dynamic";

const COPY = {
  en: { title: "Skills" },
  zh: { title: "技能" },
};

export default async function SkillsPage() {
  const locale = await getServerLocale();
  const copy = COPY[locale];
  const rows = await getEffectiveSkills();
  const detected = detectAgents();
  const installed = Object.fromEntries(detected.map((d) => [d.id, d.installed])) as Record<
    string,
    boolean
  >;
  const visibleAgents = ALL_AGENTS.filter((agent) => installed[agent]);

  return (
    <SkillsEditor
      title={copy.title}
      initial={rows}
      agents={visibleAgents}
      displayNames={AGENT_DISPLAY_NAMES}
      installed={installed}
    />
  );
}
