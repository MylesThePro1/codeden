import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

/**
 * A bounded repository map for a session's system prompt (§13 of the competitive audit): the
 * files of a checkout with their top-level symbols, in Aider's spirit but without a parser
 * dependency. It is a cheap first slice: regular expressions over source lines, a hard file and
 * character budget, no index kept between calls. A tree-sitter map is the measured upgrade, not
 * this slice (see `docs/competitive-gaps.md` §13).
 */

export interface RepoMapCaps {
  /** Source files read at most. */
  maxFiles: number;
  /** Symbols kept per file. */
  maxSymbolsPerFile: number;
  /** Characters of the whole map. */
  maxChars: number;
  /** Files larger than this are skipped (generated bundles, minified code). */
  maxFileBytes: number;
}

/** Tight bounds: the map is a hint, and it rides every session start. */
export const REPO_MAP_CAPS: RepoMapCaps = {
  maxFiles: 400,
  maxSymbolsPerFile: 20,
  maxChars: 6_000,
  maxFileBytes: 512 * 1024,
};

export interface RepoMap {
  /** The map's lines, or "" when the checkout has no source file. */
  text: string;
  /** Source files read. */
  files: number;
  /** Symbols kept. */
  symbols: number;
  /** A cap cut the map (files, symbols or characters). */
  truncated: boolean;
}

/** Folders that never hold a session's own source. */
const SKIP_DIRS = new Set([
  ".git",
  ".codeden",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".turbo",
  "release",
  "vendor",
]);

/** One top-level symbol per line, by language. */
const PATTERNS: Record<string, RegExp[]> = {
  ts: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/,
    /^\s*(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]/,
  ],
  py: [/^\s*(?:async\s+)?def\s+(\w+)/, /^\s*class\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/],
  rs: [
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/,
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type)\s+(\w+)/,
    /^\s*impl(?:<[^>]*>)?\s+(\w+)/,
  ],
  jvm: [
    /^\s*(?:public|private|protected|internal)?\s*(?:static\s+)?(?:final\s+)?(?:abstract\s+)?(?:class|interface|enum|record)\s+(\w+)/,
    /^\s*(?:public|private|protected|internal)?\s*(?:static\s+)?fun\s+(\w+)/,
  ],
  rb: [/^\s*def\s+(?:self\.)?(\w+[?!=]?)/, /^\s*(?:class|module)\s+(\w+)/],
  php: [
    /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait)\s+(\w+)/,
    /^\s*(?:public\s+)?function\s+(\w+)/,
  ],
};

const LANGUAGES: Record<string, keyof typeof PATTERNS> = {
  ".ts": "ts",
  ".tsx": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "ts",
  ".jsx": "ts",
  ".mjs": "ts",
  ".cjs": "ts",
  ".py": "py",
  ".go": "go",
  ".rs": "rs",
  ".java": "jvm",
  ".kt": "jvm",
  ".cs": "jvm",
  ".rb": "rb",
  ".php": "php",
};

/** The symbols of one source text, deduped, at most `cap`. */
export function symbolsOf(text: string, language: keyof typeof PATTERNS, cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    for (const pattern of PATTERNS[language] ?? []) {
      const name = pattern.exec(line)?.[1];
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
      if (out.length >= cap) return out;
    }
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Read `root` (bounded) and outline each source file. Deterministic: folders and files are
 * walked in sorted order, so the same checkout gives the same map.
 */
export function buildRepoMap(root: string, caps: Partial<RepoMapCaps> = {}): RepoMap {
  const c = { ...REPO_MAP_CAPS, ...caps };
  const lines: string[] = [];
  let files = 0;
  let symbols = 0;
  let chars = 0;
  let truncated = false;

  const walk = (dir: string): void => {
    if (truncated) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      const language = LANGUAGES[extname(entry.name).toLowerCase()];
      if (!language || !entry.isFile()) continue;
      if (files >= c.maxFiles) {
        truncated = true;
        return;
      }
      let text: string;
      try {
        if (statSync(full).size > c.maxFileBytes) continue;
        text = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      files++;
      const names = symbolsOf(text, language, c.maxSymbolsPerFile);
      if (names.length === 0) continue;
      const line = `${full.slice(root.length + 1).replaceAll("\\", "/")}: ${names.join(", ")}`;
      if (chars + line.length + 1 > c.maxChars) {
        truncated = true;
        return;
      }
      lines.push(line);
      chars += line.length + 1;
      symbols += names.length;
    }
  };
  walk(root);
  return { text: lines.join("\n"), files, symbols, truncated };
}

/** The block a session starts with, or null when the checkout has no source file. */
export function repoMapNote(root: string, caps?: Partial<RepoMapCaps>): string | null {
  const map = buildRepoMap(root, caps);
  if (!map.text) return null;
  const more = map.truncated ? " (truncated)" : "";
  return [
    `Repository map${more}: files with their top-level symbols. Read a file before you rely on its details; the map is an index, not the code.`,
    map.text,
  ].join("\n");
}

/** Which cap cut the map. */
export type RepoMapCut = "max_files" | "max_chars" | "max_entries";

export interface RepoMapResult extends RepoMap {
  /** The cap that cut the map, or null when the whole subtree fit. */
  truncatedBy: RepoMapCut | null;
}

/** The smallest file access a repo map needs (satisfied by `WorkspaceFs`). */
export interface RepoMapFileSource {
  list(
    maxEntries?: number,
    path?: string,
  ): Promise<{
    entries: { path: string; kind: "file" | "dir"; sizeBytes?: number }[];
    truncated: boolean;
  }>;
  readFile(path: string, maxBytes: number): Promise<{ bytes: Buffer }>;
}

function normalizeSubtree(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const trimmed = path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (trimmed === "" || trimmed === ".") return undefined;
  return trimmed;
}

function inSkippedDir(path: string): boolean {
  return path.split("/").some((segment) => SKIP_DIRS.has(segment));
}

/**
 * Build a repo map from a file source (the runner file rail). Bounded by file count, character
 * budget and the listing's own entry limit. The listing is taken from `subtree` (a path relative
 * to the workspace root, or the whole root when omitted) so files outside the subtree are never
 * read.
 */
export async function buildRepoMapFromSource(
  source: RepoMapFileSource,
  opts: {
    subtree?: string;
    maxChars?: number;
    maxFiles?: number;
    maxSymbolsPerFile?: number;
    maxFileBytes?: number;
  } = {},
): Promise<RepoMapResult> {
  const c = { ...REPO_MAP_CAPS, ...opts };
  const subtree = normalizeSubtree(opts.subtree);
  const listed = await source.list(undefined, subtree);
  const lines: string[] = [];
  let files = 0;
  let symbols = 0;
  let chars = 0;
  let truncatedBy: RepoMapCut | null = null;

  for (const entry of listed.entries) {
    if (entry.kind !== "file") continue;
    if (inSkippedDir(entry.path)) continue;
    const language = LANGUAGES[extname(entry.path).toLowerCase()];
    if (!language) continue;
    if (typeof entry.sizeBytes === "number" && entry.sizeBytes > c.maxFileBytes) continue;
    if (files >= c.maxFiles) {
      truncatedBy = "max_files";
      break;
    }
    let text: string;
    try {
      const read = await source.readFile(entry.path, c.maxFileBytes);
      text = read.bytes.toString("utf8");
    } catch {
      continue;
    }
    files++;
    const names = symbolsOf(text, language, c.maxSymbolsPerFile);
    if (names.length === 0) continue;
    const line = `${entry.path}: ${names.join(", ")}`;
    if (chars + line.length + 1 > c.maxChars) {
      truncatedBy = "max_chars";
      break;
    }
    lines.push(line);
    chars += line.length + 1;
    symbols += names.length;
  }

  if (truncatedBy === null && listed.truncated) truncatedBy = "max_entries";

  return {
    text: lines.join("\n"),
    files,
    symbols,
    truncated: truncatedBy !== null,
    truncatedBy,
  };
}
