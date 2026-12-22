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

/** Respect XDG_CONFIG_HOME on Linux; fall back to ~/.config. */
function configHome(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg && xdg.trim() !== "" && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config");
}

/** Folders where OpenCode looks for skills (global + optional project-local). */
function skillDirs(root?: string): string[] {
  const home = os.homedir();
  const dirs = [
    path.join(home, ".agents", "skills"),
    path.join(configHome(), "opencode", "skills"),
    path.join(home, ".config", "opencode", "skills"),
    path.join(home, ".claude", "skills"),
  ];
  if (root) {
    dirs.push(
      path.join(root, ".opencode", "skills"),
      path.join(root, ".agents", "skills"),
      path.join(root, ".claude", "skills"),
    );
  }
  return [...new Set(dirs)];
}

/** True if `<dir>/<name>/SKILL.md` exists in one of the known folders. */
export async function skillInstalled(name: string, root?: string): Promise<boolean> {
  for (const dir of skillDirs(root)) {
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
export async function missingRequiredSkills(root?: string): Promise<string[]> {
  const missing: string[] = [];
  for (const name of REQUIRED_SKILLS) {
    if (!(await skillInstalled(name, root))) missing.push(name);
  }
  return missing;
}

/** Warning line ready for a tool response (empty string when all good). */
export async function requiredSkillsWarning(root?: string): Promise<string> {
  const missing = await missingRequiredSkills(root);
  if (missing.length === 0) return "";
  return [
    `Warning: required skills not installed: ${missing.join(", ")}.`,
    "This MCP references them by name in steps; install them in ~/.agents/skills (for example: git clone of mattpocock/skills with the skill folders symlinked), $XDG_CONFIG_HOME/opencode/skills, or <project>/.opencode/skills.",
    "The graph still works: steps that declare a missing skill will not be able to load it.",
  ].join("\n");
}

/** Warning for the skills declared on one step, if any is not installed. */
export async function declaredSkillsWarning(skills: string[], root?: string): Promise<string> {
  if (skills.length === 0) return "";
  const missing: string[] = [];
  for (const name of skills) {
    if (!(await skillInstalled(name, root))) missing.push(name);
  }
  if (missing.length === 0) return "";
  return `Warning: declared skills not installed: ${missing.join(", ")}. Install them in ~/.agents/skills, $XDG_CONFIG_HOME/opencode/skills, <project>/.opencode/skills, or fix the name.`;
}
