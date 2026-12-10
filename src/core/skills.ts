import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Skills required by this MCP (referenced by name in steps, never copied into
 * the graph). The check is SOFT: when they are missing the tool warns but does
 * not block.
 */
export const REQUIRED_SKILLS = [
  "grilling",
  "grill-me",
  "tdd",
  "diagnosing-bugs",
  "code-review",
  "retro",
  "domain-modeling",
  "codebase-design",
  "writing-for-agents",
  "improve-codebase-architecture",
] as const;

/** Folders where OpenCode looks for skills (the first existing one is enough). */
function skillDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, ".agents", "skills"),
    path.join(home, ".config", "opencode", "skills"),
    path.join(home, ".claude", "skills"),
  ];
}

/** True if `<dir>/<name>/SKILL.md` exists in one of the known folders. */
export async function skillInstalled(name: string): Promise<boolean> {
  for (const dir of skillDirs()) {
    try {
      await fs.access(path.join(dir, name, "SKILL.md"));
      return true;
    } catch {
      // try the next folder
    }
  }
  return false;
}

/** Required skills that are not installed (empty = all good). */
export async function missingRequiredSkills(): Promise<string[]> {
  const missing: string[] = [];
  for (const name of REQUIRED_SKILLS) {
    if (!(await skillInstalled(name))) missing.push(name);
  }
  return missing;
}

/** Warning line ready for a tool response (empty string when all good). */
export async function requiredSkillsWarning(): Promise<string> {
  const missing = await missingRequiredSkills();
  if (missing.length === 0) return "";
  return [
    `Warning: required skills not installed: ${missing.join(", ")}.`,
    "This MCP references them by name in steps; install them in ~/.agents/skills (for example: git clone of mattpocock/skills with the skill folders symlinked).",
    "The graph still works: steps that declare a missing skill will not be able to load it.",
  ].join("\n");
}

/** Warning for the skills declared on one step, if any is not installed. */
export async function declaredSkillsWarning(skills: string[]): Promise<string> {
  if (skills.length === 0) return "";
  const missing: string[] = [];
  for (const name of skills) {
    if (!(await skillInstalled(name))) missing.push(name);
  }
  if (missing.length === 0) return "";
  return `Warning: declared skills not installed: ${missing.join(", ")}. Install them in ~/.agents/skills or fix the name.`;
}
