import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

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

function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "task"
  );
}

function existingNames(projectPath: string): Set<string> {
  const base = join(projectPath, "freebuff-tasks");
  const doneDir = join(base, "done");
  const names = new Set<string>();
  if (existsSync(base)) {
    for (const n of readdirSync(base)) {
      if (n.endsWith(".md")) names.add(n);
    }
  }
  if (existsSync(doneDir)) {
    for (const n of readdirSync(doneDir)) {
      if (n.endsWith(".md")) names.add(n);
    }
  }
  return names;
}

function taskFileName(projectPath: string, title: string): string {
  const base = slugifyTitle(title);
  const names = existingNames(projectPath);
  const name = `${base}.md`;
  if (!names.has(name)) return name;
  let i = 2;
  while (names.has(`${base}-${i}.md`)) i += 1;
  return `${base}-${i}.md`;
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
  const name = taskFileName(projectPath, input.title);
  const path = join(base, name);
  const lines: string[] = [];
  lines.push(`# ${input.title}`);
  lines.push("");
  lines.push("## Goal");
  lines.push(input.goal);
  lines.push("");
  if (input.filesToRead?.length) {
    lines.push("## Files to read");
    for (const f of input.filesToRead) lines.push(`- ${f}`);
    lines.push("");
  }
  if (input.steps?.length) {
    lines.push("## Steps");
    input.steps.forEach((s, i) => {
      lines.push(`${i + 1}. ${s}`);
    });
    lines.push("");
  }
  if (input.checks?.length) {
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
