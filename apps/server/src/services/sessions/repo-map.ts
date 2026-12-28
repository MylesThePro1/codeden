import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

/**
 * A bounded repository map for a session's system prompt (§13 of the competitive audit): the
 * files of a checkout with their top-level symbols, in Aider's spirit but without a parser
 * dependency. Uses per-language regular expressions with lightweight comment stripping, a hard
 * file and character budget, and no index kept between calls. Opt-in `mode: "ranked"` adds
 * deterministic cross-file centrality and recency (`mtimeMs`) ranking before truncation. A
 * tree-sitter map remains a separate packaging decision (see `docs/competitive-gaps.md` §13).
 */

export type RepoMapMode = "outline" | "ranked";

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

export interface RepoMapOptions extends Partial<RepoMapCaps> {
  /** `"outline"` (default, sorted walk) or `"ranked"` (centrality + recency before truncation). */
  mode?: RepoMapMode;
}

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

export type RepoMapLanguage = "ts" | "py" | "go" | "rs" | "java" | "kt" | "cs" | "rb" | "php";

/** Control-flow keywords that can accidentally resemble a method declaration in C-like languages. */
const NON_SYMBOL_NAMES = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "catch",
  "finally",
  "return",
  "throw",
  "new",
  "super",
  "this",
  "typeof",
  "delete",
  "void",
  "yield",
  "await",
  "synchronized",
  "try",
]);

/** One declaration per line, by language. */
const PATTERNS: Record<RepoMapLanguage, RegExp[]> = {
  ts: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/,
    /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/,
    /^\s*(?:export\s+)?(?:default\s+)?(?:namespace|module)\s+([A-Za-z_$][\w$]*)/,
  ],
  py: [
    /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
    /^\s*class\s+([A-Za-z_]\w*)\s*[:(]/,
    /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=\s*/,
    /^([A-Za-z_]\w*)\s*:\s*[A-Za-z_][\w.[\], |]*\s*(?:=|$)/,
  ],
  go: [
    /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[[(]/,
    /^type\s+([A-Za-z_]\w*)\s+(?:struct|interface|[\w[\]*])/,
    /^(?:const|var)\s+([A-Za-z_]\w*)\b/,
  ],
  rs: [
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]+"\s+)?fn\s+([A-Za-z_]\w*)/,
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type|mod|union|const|static)\s+([A-Za-z_]\w*)/,
    /^\s*impl(?:<[^>]*>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_]\w*)/,
    /^\s*macro_rules!\s+([A-Za-z_]\w*)/,
  ],
  java: [
    /^\s*(?:(?:public|private|protected|static|final|abstract|sealed|non-sealed|strictfp|default)\s+)*(?:class|interface|enum|record|@interface)\s+([A-Za-z_]\w*)/,
    /^\s*(?:public|private|protected)\s+(?:(?:static|final|abstract|synchronized|native|default)\s+)*(?:<[^>]+>\s+)?[\w<>[\].,?]+\s+([A-Za-z_]\w*)\s*\(/,
  ],
  kt: [
    /^\s*(?:(?:public|private|protected|internal|abstract|open|final|sealed|data|value|enum|inner|annotation|expect|actual)\s+)*(?:class|interface|object|typealias)\s+([A-Za-z_]\w*)/,
    /^\s*(?:(?:public|private|protected|internal|open|override|final|suspend|inline|operator|infix|tailrec|external|abstract|expect|actual)\s+)*fun\s+(?:<[^>]+>\s+)?(?:[A-Za-z_][\w<>?.]*\.)?([A-Za-z_]\w*)\s*\(/,
    /^(?:(?:public|private|protected|internal|const|lateinit|open|override|final)\s+)*(?:val|var)\s+([A-Za-z_]\w*)\s*[:=]/,
  ],
  cs: [
    /^\s*(?:public|private|protected|internal)?\s*(?:static\s+)?(?:final\s+)?(?:abstract\s+)?(?:sealed\s+)?(?:partial\s+)?(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/,
  ],
  rb: [/^\s*def\s+(?:self\.)?(\w+[?!=]?)/, /^\s*(?:class|module)\s+(\w+)/],
  php: [
    /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+(\w+)/,
    /^\s*(?:public\s+|protected\s+|private\s+)?(?:static\s+)?function\s+(\w+)/,
  ],
};

const LANGUAGES: Record<string, RepoMapLanguage> = {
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
  ".java": "java",
  ".kt": "kt",
  ".kts": "kt",
  ".cs": "cs",
  ".rb": "rb",
  ".php": "php",
};

/**
 * Strip line and block comments while preserving line structure so single-line extractors never
 * pick up commented-out declarations. Avoids mutating URLs such as `https://...`.
 */
export function stripComments(text: string, language: RepoMapLanguage): string {
  if (language === "py" || language === "rb") {
    return text
      .split("\n")
      .map((line) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith("#")) return "";
        return line.replace(/(^|\s)#.*$/, "$1");
      })
      .join("\n");
  }
  const withoutBlock = text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
  return withoutBlock
    .split("\n")
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//")) return "";
      if (language === "php" && trimmed.startsWith("#")) return "";
      return line.replace(/(^|[^:])\/\/.*$/, "$1");
    })
    .join("\n");
}

/** The symbols of one source text, deduped, at most `cap`. */
export function symbolsOf(text: string, language: RepoMapLanguage, cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const cleaned = stripComments(text, language);
  for (const line of cleaned.split("\n")) {
    for (const pattern of PATTERNS[language] ?? []) {
      const name = pattern.exec(line)?.[1];
      if (!name || NON_SYMBOL_NAMES.has(name) || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
      if (out.length >= cap) return out;
    }
    if (out.length >= cap) break;
  }
  return out;
}

interface ScannedFile {
  path: string;
  language: RepoMapLanguage;
  symbols: string[];
  cleanedText: string;
  mtimeMs?: number;
}

/** Extract cross-file reference tokens (import/require/use/include paths) from stripped text. */
function importTokensOf(text: string, language: RepoMapLanguage): Set<string> {
  const tokens = new Set<string>();
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const norm = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (norm.length >= 2) tokens.add(norm);
    const stem = basename(norm, extname(norm));
    if (stem.length >= 3) tokens.add(stem);
  };

  if (language === "ts") {
    for (const m of text.matchAll(/(?:from|import|require)\s*\(?["'`]([^"'`]+)["'`]/g)) {
      add(m[1]);
    }
  } else if (language === "py") {
    for (const m of text.matchAll(/^\s*from\s+([\w.]+)\s+import\b/gm)) {
      const last = m[1]?.split(".").pop();
      add(last);
      add(m[1]?.replaceAll(".", "/"));
    }
    for (const m of text.matchAll(/^\s*import\s+([\w.,\s]+)/gm)) {
      for (const part of (m[1] ?? "").split(",")) {
        const mod = part.trim().split(/\s+/)[0];
        if (mod) add(mod.split(".").pop());
      }
    }
  } else if (language === "go") {
    for (const m of text.matchAll(/"([^"]+)"/g)) add(m[1]);
  } else if (language === "rs") {
    for (const m of text.matchAll(/^\s*(?:pub\s+)?(?:use|mod)\s+([\w:]+)/gm)) {
      for (const seg of (m[1] ?? "").split("::")) {
        if (seg && seg !== "crate" && seg !== "self" && seg !== "super") add(seg);
      }
    }
  } else if (language === "java" || language === "kt" || language === "cs") {
    for (const m of text.matchAll(/^\s*(?:import|using)\s+(?:static\s+)?([\w.]+)/gm)) {
      const last = m[1]?.split(".").pop();
      if (last && last !== "*") add(last);
    }
  } else {
    for (const m of text.matchAll(/(?:require|include)(?:_once)?\s*\(?["']([^"']+)["']/g)) {
      add(m[1]);
    }
  }
  return tokens;
}

/**
 * Rank scanned files deterministically by cross-file centrality (import/reference and symbol
 * in-degree, excluding self-references) plus normalized recency (`mtimeMs`, degrading to 0 when
 * absent or uniform). Tie-breaks ascending by path.
 */
function rankFiles(files: ScannedFile[]): ScannedFile[] {
  if (files.length <= 1) return files;

  const importSets = files.map((f) => importTokensOf(f.cleanedText, f.language));
  const wordSets = files.map((f) => {
    const words = new Set<string>();
    for (const m of f.cleanedText.matchAll(/\b[A-Za-z_][\w$]{3,}\b/g)) {
      words.add(m[0]);
    }
    return words;
  });

  const mtimes = files
    .map((f) => f.mtimeMs)
    .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0);
  const hasRecencyRange = mtimes.length > 0;
  const minMtime = hasRecencyRange ? Math.min(...mtimes) : 0;
  const maxMtime = hasRecencyRange ? Math.max(...mtimes) : 0;
  const span = maxMtime - minMtime;

  const scores = files.map((target, targetIdx) => {
    const stem = basename(target.path, extname(target.path));
    const noExt = target.path.slice(0, target.path.length - extname(target.path).length);
    const distinctiveSymbols = target.symbols.filter((s) => s.length >= 4);
    let centrality = 0;

    for (let srcIdx = 0; srcIdx < files.length; srcIdx++) {
      if (srcIdx === targetIdx) continue;
      const imports = importSets[srcIdx];
      const words = wordSets[srcIdx];
      if (!imports || !words) continue;
      const importHit =
        imports.has(target.path) ||
        imports.has(noExt) ||
        (stem.length >= 3 && stem !== "index" && imports.has(stem));
      const symbolHit = distinctiveSymbols.some((sym) => words.has(sym));
      if (importHit) centrality += 2;
      else if (symbolHit) centrality += 1;
    }

    const recency =
      span > 0 &&
      typeof target.mtimeMs === "number" &&
      Number.isFinite(target.mtimeMs) &&
      target.mtimeMs > 0
        ? (target.mtimeMs - minMtime) / span
        : 0;

    return {
      file: target,
      score: centrality + recency * 0.5,
    };
  });

  scores.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  return scores.map((s) => s.file);
}

/**
 * Read `root` (bounded) and outline each source file. Deterministic: in default `"outline"` mode
 * folders and files are walked in sorted order; in opt-in `"ranked"` mode files are ranked by
 * cross-file centrality and recency (`mtimeMs`) before truncating to `maxChars`.
 */
export function buildRepoMap(root: string, opts: RepoMapOptions = {}): RepoMap {
  const c = { ...REPO_MAP_CAPS, ...opts };
  const mode: RepoMapMode = opts.mode ?? "outline";

  if (mode === "outline") {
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

  const scanned: ScannedFile[] = [];
  let files = 0;
  let truncated = false;

  const walk = (dir: string): void => {
    if (files >= c.maxFiles) {
      truncated = true;
      return;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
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
      let mtimeMs: number | undefined;
      try {
        const stat = statSync(full);
        if (stat.size > c.maxFileBytes) continue;
        mtimeMs = stat.mtimeMs;
        text = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      files++;
      const cleanedText = stripComments(text, language);
      const names = symbolsOf(text, language, c.maxSymbolsPerFile);
      scanned.push({
        path: full.slice(root.length + 1).replaceAll("\\", "/"),
        language,
        symbols: names,
        cleanedText,
        mtimeMs,
      });
    }
  };
  walk(root);

  const ranked = rankFiles(scanned);
  const lines: string[] = [];
  let symbols = 0;
  let chars = 0;
  for (const item of ranked) {
    if (item.symbols.length === 0) continue;
    const line = `${item.path}: ${item.symbols.join(", ")}`;
    if (chars + line.length + 1 > c.maxChars) {
      truncated = true;
      break;
    }
    lines.push(line);
    chars += line.length + 1;
    symbols += item.symbols.length;
  }

  return { text: lines.join("\n"), files, symbols, truncated };
}

/** The block a session starts with, or null when the checkout has no source file. */
export function repoMapNote(root: string, opts?: RepoMapOptions): string | null {
  const map = buildRepoMap(root, opts);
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
    entries: { path: string; kind: "file" | "dir"; sizeBytes?: number; mtimeMs?: number }[];
    truncated: boolean;
  }>;
  readFile(path: string, maxBytes: number): Promise<{ bytes: Buffer }>;
}

function normalizeSubtree(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const trimmed = path.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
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
    mode?: RepoMapMode;
  } = {},
): Promise<RepoMapResult> {
  const c = { ...REPO_MAP_CAPS, ...opts };
  const mode: RepoMapMode = opts.mode ?? "outline";
  const subtree = normalizeSubtree(opts.subtree);
  const listed = await source.list(undefined, subtree);

  if (mode === "outline") {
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

  const scanned: ScannedFile[] = [];
  let files = 0;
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
    const cleanedText = stripComments(text, language);
    const names = symbolsOf(text, language, c.maxSymbolsPerFile);
    scanned.push({
      path: entry.path,
      language,
      symbols: names,
      cleanedText,
      mtimeMs: entry.mtimeMs,
    });
  }

  const ranked = rankFiles(scanned);
  const lines: string[] = [];
  let symbols = 0;
  let chars = 0;
  for (const item of ranked) {
    if (item.symbols.length === 0) continue;
    const line = `${item.path}: ${item.symbols.join(", ")}`;
    if (chars + line.length + 1 > c.maxChars) {
      truncatedBy = "max_chars";
      break;
    }
    lines.push(line);
    chars += line.length + 1;
    symbols += item.symbols.length;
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
