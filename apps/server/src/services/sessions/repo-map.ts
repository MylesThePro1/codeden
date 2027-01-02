import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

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

/** Which cap stopped the map. */
export type RepoMapTruncation = "maxFiles" | "maxChars" | "maxSymbolsPerFile" | null;

export interface RepoMap {
  /** The map's lines, or "" when the checkout has no source file. */
  text: string;
  /** Source files read. */
  files: number;
  /** Symbols kept. */
  symbols: number;
  /** A cap cut the map (files, symbols or characters). */
  truncated: boolean;
  /** Which cap cut the map, when truncated. */
  truncatedBy: RepoMapTruncation;
  /** Wall-clock milliseconds to build. */
  durationMs: number;
}

export interface RepoMapOptions {
  /**
   * Rank files by a cheap centrality/recency mix instead of path order. Centrality is the
   * number of other mapped files whose text mentions the file's stem; recency is mtime.
   */
  rank?: boolean;
  /** Only include files under this repo-relative directory (no leading slash). */
  subtree?: string;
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
    // function declarations (including overloads, generators, declare/default/async)
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/,
    // classes (abstract/declare/default)
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    // interfaces (declare/default)
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/,
    // type aliases, including generics (`type X<T> =`)
    /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/,
    // enums, including `const enum`
    /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
    // const/let/var bindings (exported consts), but not `const enum`
    /^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+(?!enum\b)([A-Za-z_$][\w$]*)\s*[:=]/,
    // namespaces/modules
    /^\s*(?:export\s+)?(?:declare\s+)?(?:namespace|module)\s+([A-Za-z_$][\w$]*)/,
  ],
  py: [/^\s*(?:async\s+)?def\s+(\w+)/, /^\s*class\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/, /^const\s+(\w+)/, /^var\s+(\w+)/],
  rs: [
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)/,
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type|union)\s+(\w+)/,
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z_]\w*)/,
    /^\s*impl(?:<[^>]*>)?\s+(\w+)/,
  ],
  jvm: [
    /^\s*(?:(?:public|private|protected|internal|sealed|open|data|value|abstract|static|final)\s+)*(?:class|interface|enum|record|object)\s+(\w+)/,
    /^\s*(?:(?:public|private|protected|internal|suspend|inline|override|open|tailrec|actual|expect)\s+)*fun\s+(\w+)/,
  ],
  rb: [/^\s*def\s+(?:self\.)?(\w+[?!=]?)/, /^\s*(?:class|module)\s+(\w+)/],
  php: [
    /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+(\w+)/,
    /^\s*(?:public|private|protected|static|\s)*function\s+(\w+)/,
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

interface Candidate {
  rel: string;
  names: string[];
  mtimeMs: number;
  text: string;
  stem: string;
}

/** The symbols of one source text, deduped, at most `cap`. */
export function symbolsOf(
  text: string,
  language: keyof typeof PATTERNS,
  cap: number,
): string[] {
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

function normalizeSubtree(subtree: string | undefined): string | null {
  if (!subtree) return null;
  const clean = subtree.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!clean || clean === ".") return null;
  // Reject obvious escapes; the real containment check happens against the root.
  if (clean.startsWith("..") || clean.includes("/../")) return null;
  return clean;
}

function inSubtree(rel: string, subtree: string | null): boolean {
  if (!subtree) return true;
  return rel === subtree || rel.startsWith(`${subtree}/`);
}

function stemOf(rel: string): string {
  const base = rel.split("/").pop() ?? rel;
  return base.replace(/\.[^.]+$/, "");
}

function countImportedBy(candidates: Candidate[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of candidates) counts.set(c.rel, 0);
  for (const target of candidates) {
    const stem = target.stem;
    if (stem.length < 3) continue;
    let n = 0;
    for (const other of candidates) {
      if (other.rel === target.rel) continue;
      if (other.text.includes(stem)) n++;
    }
    counts.set(target.rel, n);
  }
  return counts;
}

function rankCandidates(candidates: Candidate[]): Candidate[] {
  const importedBy = countImportedBy(candidates);
  const maxMtime = Math.max(1, ...candidates.map((c) => c.mtimeMs));
  const maxImported = Math.max(1, ...candidates.map((c) => importedBy.get(c.rel) ?? 0));
  return [...candidates].sort((a, b) => {
    const scoreA = (importedBy.get(a.rel) ?? 0) / maxImported + a.mtimeMs / maxMtime * 0.25;
    const scoreB = (importedBy.get(b.rel) ?? 0) / maxImported + b.mtimeMs / maxMtime * 0.25;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.rel.localeCompare(b.rel);
  });
}

/**
 * Read `root` (bounded) and outline each source file. Deterministic: by default folders and
 * files are walked in sorted order, so the same checkout gives the same map. With `rank`,
 * files are ordered by a cheap centrality/recency mix within the same hard caps.
 */
export function buildRepoMap(
  root: string,
  caps: Partial<RepoMapCaps> = {},
  options: RepoMapOptions = {},
): RepoMap {
  const started = Date.now();
  const c = { ...REPO_MAP_CAPS, ...caps };
  const subtree = normalizeSubtree(options.subtree);
  const lines: string[] = [];
  const candidates: Candidate[] = [];
  let files = 0;
  let symbols = 0;
  let chars = 0;
  let truncated = false;
  let truncatedBy: RepoMapTruncation = null;
  let hitMaxFiles = false;

  const walk = (dir: string): void => {
    if (hitMaxFiles) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (hitMaxFiles) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      const language = LANGUAGES[extname(entry.name).toLowerCase()];
      if (!language || !entry.isFile()) continue;
      const rel = relative(root, full).replaceAll("\\", "/");
      if (!inSubtree(rel, subtree)) continue;
      if (files >= c.maxFiles) {
        hitMaxFiles = true;
        truncated = true;
        truncatedBy = "maxFiles";
        return;
      }
      let text: string;
      let mtimeMs = 0;
      try {
        const st = statSync(full);
        if (st.size > c.maxFileBytes) continue;
        mtimeMs = st.mtimeMs;
        text = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      files++;
      const names = symbolsOf(text, language, c.maxSymbolsPerFile);
      if (names.length === 0) continue;
      if (names.length >= c.maxSymbolsPerFile) {
        // There may have been more; mark as symbol-truncated only if nothing more severe hit.
        if (!truncatedBy) {
          truncated = true;
          truncatedBy = "maxSymbolsPerFile";
        }
      }
      candidates.push({ rel, names, mtimeMs, text, stem: stemOf(rel) });
    }
  };
  walk(root);

  const ordered = options.rank ? rankCandidates(candidates) : candidates;
  for (const item of ordered) {
    const line = `${item.rel}: ${item.names.join(", ")}`;
    // +1 matches the legacy budget (counted a newline per line, including the first).
    if (chars + line.length + 1 > c.maxChars) {
      truncated = true;
      truncatedBy = "maxChars";
      break;
    }
    lines.push(line);
    chars += line.length + 1;
    symbols += item.names.length;
  }

  return {
    text: lines.join("\n"),
    files,
    symbols,
    truncated,
    truncatedBy: truncated ? truncatedBy : null,
    durationMs: Date.now() - started,
  };
}

/** The block a session starts with, or null when the checkout has no source file. */
export function repoMapNote(
  root: string,
  caps?: Partial<RepoMapCaps>,
  options?: RepoMapOptions,
): string | null {
  const map = buildRepoMap(root, caps, options);
  if (!map.text) return null;
  const more = map.truncated ? " (truncated)" : "";
  return [
    `Repository map${more}: files with their top-level symbols. Read a file before you rely on its details; the map is an index, not the code.`,
    map.text,
  ].join("\n");
}
