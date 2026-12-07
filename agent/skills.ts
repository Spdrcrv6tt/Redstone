// Skills: playbooks for kinds of jobs, one Markdown file each in agent/skills (front matter: name, description).
// The system prompt lists them (name and description); the skill tool loads one when a job matches.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface SkillInfo {
  name: string;
  description: string;
  file: string;
}

function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

export function listSkills(dir: string): SkillInfo[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !f.startsWith("_"))
    .map((f) => {
      const file = path.join(dir, f);
      const { meta } = frontMatter(readFileSync(file, "utf8"));
      return { name: meta.name || f.slice(0, -3), description: meta.description || "", file };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function loadSkill(name: string, dir: string): { ok: boolean; text: string } {
  const all = listSkills(dir);
  const want = name.toLowerCase().replace(/\.md$/, "");
  const hit = all.find((s) => s.name.toLowerCase() === want);
  if (!hit) return { ok: false, text: `No skill called "${name}". Skills: ${all.map((s) => s.name).join(", ") || "(none)"}.` };
  const { body } = frontMatter(readFileSync(hit.file, "utf8"));
  return { ok: true, text: `Skill ${hit.name} (from ${hit.file}). Follow it.\n\n${body.trim()}` };
}
