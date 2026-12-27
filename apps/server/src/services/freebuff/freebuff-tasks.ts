import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { slugify } from "../projects/project-service";

export interface FreebuffTaskFile {
  name: string;
  path: string;
  status: "open" | "done";
  title: string;
  content: string;
}

export interface WriteFreebuffTaskInput {
  title: string;
  goal: string;
  filesToRead?: string[];
  steps?: string[];
  checks?: string[];
  done?: string;
  issueNumber?: number;
}

function ensureDir(p: string) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

function taskFileName(title: string): string {
  const slug = slugify(title).slice(0, 60) || "task";
  return `${slug}.md`;
}

export function listFreebuffTasks(projectPath: string): FreebuffTaskFile[] {
  const base = join(projectPath, "freebuff-tasks");
  const doneDir = join(base, "done");
  const out: FreebuffTaskFile[] = [];
  if (existsSync(base)) {
    for (const name of readdirSync(base)) {
      const p = join(base, name);
      if (!statSync(p).isFile()) continue;
      if (!name.endsWith(".md")) continue;
      const content = readFileSync(p, "utf8");
      const title = content.match(/^#\s*(.+)$/m)?.[1]?.trim() || basename(name, ".md");
      out.push({ name, path: p, status: "open", title, content });
    }
  }
  if (existsSync(doneDir)) {
    for (const name of readdirSync(doneDir)) {
      const p = join(doneDir, name);
      if (!statSync(p).isFile()) continue;
      if (!name.endsWith(".md")) continue;
      const content = readFileSync(p, "utf8");
      const title = content.match(/^#\s*(.+)$/m)?.[1]?.trim() || basename(name, ".md");
      out.push({ name, path: p, status: "done", title, content });
    }
  }
  return out;
}

export function writeFreebuffTask(
  projectPath: string,
  input: WriteFreebuffTaskInput,
): { name: string; path: string } {
  const base = join(projectPath, "freebuff-tasks");
  ensureDir(base);
  const name = taskFileName(input.title);
  const path = join(base, name);
  const lines: string[] = [];
  lines.push(`# ${input.title}`);
  lines.push("");
  lines.push("## Goal");
  lines.push(input.goal);
  lines.push("");
  if (input.filesToRead && input.filesToRead.length) {
    lines.push("## Files to read");
    for (const f of input.filesToRead) lines.push(`- ${f}`);
    lines.push("");
  }
  if (input.steps && input.steps.length) {
    lines.push("## Steps");
    input.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push("");
  }
  if (input.checks && input.checks.length) {
    lines.push("## Checks");
    for (const c of input.checks) lines.push(`- ${c}`);
    lines.push("");
  }
  if (input.done) {
    lines.push("## What done looks like");
    lines.push(input.done);
    lines.push("");
  }
  lines.push(`Write your result to freebuff-tasks/done/${name}`);
  lines.push("");
  writeFileSync(path, lines.join("\n"), "utf8");
  return { name, path };
}
