// The docs guard's checks, kept pure so the proving tests need no repository:
//
// - every repo file path a doc or comment mentions still exists;
// - no doc or comment describes a behaviour on the REMOVED list.
//
// An allow entry excuses one hit by file and reference (a path) or file and pattern (a removed
// behaviour), always with a reason. An entry that excuses nothing is stale and fails too, so
// the allow list shrinks with the prose it was written for.

/**
 * A path-like token in prose: a relative path with a slash and a file extension, e.g.
 * `docs/DESIGN.md`, `scripts/release/changes.mjs` or `apps/web/src/x.tsx:12`. URLs, absolute
 * paths (`/etc/...`, `~/.codeden/...`), placeholders (`<dir>`, `*.ts`, `$HOME/...`) and bare
 * file names are left alone: they are not repository files.
 */
const PATH = /(?:^|[\s`'"(<[])((?:\.{1,2}\/|[\w@.-]+\/)[\w@./-]*[\w@])/g;
const EXTENSION =
  /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|jsonc|md|ya?ml|sh|ps1|sql|toml|css|html|txt|snap)$/;

/** The repository paths a line of prose mentions, with any `:line` suffix removed. */
export function pathReferences(line) {
  const found = [];
  for (const match of line.matchAll(PATH)) {
    const reference = match[1].replace(/:\d+(?:-\d+)?$/, "");
    if (!EXTENSION.test(reference)) continue;
    if (reference.startsWith(".")) continue;
    if (/^(?:https?|node|file):/.test(reference)) continue;
    if (/[*<>$%{}|\\]/.test(reference)) continue;
    if (reference.endsWith("/")) continue;
    found.push(reference);
  }
  return found;
}

/**
 * The comment text of each line of a source file, with its 1-based line number. `//` and
 * `/* ... *\/` for JavaScript and TypeScript, `#` for shell and PowerShell. Code before a
 * trailing comment is dropped: only what the comment says is checked.
 */
export function commentLines(file, text) {
  const hash = /\.(?:sh|ps1)$/.test(file);
  const lines = [];
  let inBlock = false;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    let comment = "";
    if (inBlock) {
      comment = trimmed;
      if (trimmed.includes("*/")) inBlock = false;
    } else if (!hash && trimmed.startsWith("/*")) {
      comment = trimmed;
      if (!trimmed.includes("*/")) inBlock = true;
    } else if (!hash && trimmed.startsWith("*")) {
      comment = trimmed;
    } else if (hash) {
      const at = line.search(/(^|\s)#/);
      if (at >= 0) comment = line.slice(at).trimStart();
    } else {
      const at = line.indexOf("//");
      if (at >= 0) comment = line.slice(at);
    }
    if (comment) lines.push({ number: index + 1, text: comment });
  }
  return lines;
}

/**
 * Checks one pass over `entries` (`{ file, lines: [{ number, text }] }`). `exists(reference,
 * file)` says whether a mentioned path exists. `removed` is `{ id, what, replacedBy,
 * patterns }` and `allowed` is `{ file, reference?, entry?, pattern?, reason }`.
 */
export function checkEntries(entries, { exists, removed = [], allowed = [] } = {}) {
  const failures = [];
  const used = new Set();
  const allowFor = (file, text, matches) =>
    allowed.findIndex((entry, at) => !used.has(at) && entry.file === file && matches(entry, text));
  for (const one of entries) {
    for (const { number, text } of one.lines) {
      for (const reference of pathReferences(text)) {
        if (exists(reference, one.file)) continue;
        const at = allowFor(one.file, text, (entry) => entry.reference === reference);
        if (at >= 0) {
          used.add(at);
          continue;
        }
        failures.push({ file: one.file, line: number, kind: "path", reference, text });
      }
      for (const gone of removed) {
        for (const pattern of gone.patterns) {
          if (!pattern.test(text)) continue;
          const at = allowFor(
            one.file,
            text,
            (entry) =>
              entry.pattern !== undefined &&
              new RegExp(entry.pattern, "i").test(text) &&
              (entry.entry === undefined || entry.entry === gone.id),
          );
          if (at >= 0) {
            used.add(at);
            continue;
          }
          failures.push({
            file: one.file,
            line: number,
            kind: "removed",
            id: gone.id,
            what: gone.what,
            replacedBy: gone.replacedBy,
            text,
          });
        }
      }
    }
  }
  const staleAllows = allowed.filter((_, at) => !used.has(at));
  return { failures, staleAllows };
}

/** One line for a failure, as the guard prints it. */
export function describeFailure(failure) {
  if (failure.kind === "path") {
    return `${failure.file}:${failure.line}: mentions ${failure.reference}, which does not exist`;
  }
  return `${failure.file}:${failure.line}: describes removed behaviour "${failure.what}" - now: ${failure.replacedBy}`;
}
