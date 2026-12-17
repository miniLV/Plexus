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
  en: {
    title: "Skills",
    description:
      "All skills across your agents and the Plexus store. See current and latest versions, update tracked skills, and use Agent overrides only when you need per-agent control.",
  },
  zh: {
    title: "技能",
    description:
      "汇总所有 Agent 和 Plexus store 里的技能。查看当前/最新版本、更新已跟踪的技能；默认所有已安装 Agent 共用一份配置，需要单独开关时再展开「按 Agent 配置」。",
  },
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
    <div className="space-y-8">
      <header>
        <h1 className="plexus-display mb-2">{copy.title}</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-plexus-text-2">{copy.description}</p>
      </header>
      <SkillsEditor
        initial={rows}
        agents={visibleAgents}
        displayNames={AGENT_DISPLAY_NAMES}
        installed={installed}
      />
    </div>
  );
}
