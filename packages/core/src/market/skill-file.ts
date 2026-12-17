import { parseSkillMarkdown } from "../store/skills.js";
import { nonEmptyString } from "./source.js";

export interface ParsedSkillFile {
  frontmatter: Record<string, unknown>;
  body: string;
  name: string;
  description?: string;
}

/**
 * Parse and validate an upstream `SKILL.md`.
 *
 * Shared by market install and tracked skill updates so a skill installed from
 * a repository can always be updated from the same upstream layout: both paths
 * require YAML frontmatter with a non-empty `name`. (Install previously
 * synthesized a fallback name, while updates rejected the same file, leaving
 * such skills permanently non-updatable.)
 */
export function parseSkillFile(raw: string): ParsedSkillFile | { error: string } {
  if (!raw.trim()) return { error: "file is empty" };
  const { frontmatter, body } = parseSkillMarkdown(raw);
  if (Object.keys(frontmatter).length === 0) return { error: "missing YAML frontmatter" };
  const name = nonEmptyString(frontmatter.name);
  if (!name) return { error: "frontmatter is missing a non-empty name" };
  const description = nonEmptyString(frontmatter.description);
  return {
    frontmatter,
    body,
    name,
    ...(description ? { description } : {}),
  };
}
