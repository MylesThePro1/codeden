/**
 * A SQLite failure as the agent CLIs and CodeDen's own store report it: a generic wrapper
 * ("Failed to execute statement", "Storage is in use by another process") with the driver's
 * code, message and statement somewhere in its fields or its cause chain (Drizzle wraps the
 * driver error, OpenCode wraps its StorageError). A message that only says the wrapper's words
 * cannot be acted on - it reads the same for a locked database, a full disk and a bad value -
 * so the real code, message and statement are pulled out of the whole chain instead.
 */

/** SQLite's primary result codes, named with what they mean for the session. */
const SQLITE: Record<number, { name: string; meaning: string }> = {
  5: { name: "SQLITE_BUSY", meaning: "another process holds the database" },
  6: { name: "SQLITE_LOCKED", meaning: "a table is locked inside this connection" },
  10: { name: "SQLITE_IOERR", meaning: "an I/O error reading or writing the database" },
  11: { name: "SQLITE_CORRUPT", meaning: "the database file is corrupt" },
  13: { name: "SQLITE_FULL", meaning: "the disk is full" },
  14: { name: "SQLITE_CANTOPEN", meaning: "the database file cannot be opened" },
  18: { name: "SQLITE_TOOBIG", meaning: "a value is too large for the database" },
  19: { name: "SQLITE_CONSTRAINT", meaning: "a constraint failed" },
  20: { name: "SQLITE_MISMATCH", meaning: "a value has the wrong type" },
  21: { name: "SQLITE_MISUSE", meaning: "the database was used wrongly" },
  26: { name: "SQLITE_NOTADB", meaning: "the file is not a database" },
};

/** What the failure means for the session that hit it. */
export type DatabaseFailureKind = "busy" | "full" | "too_large" | "other";

export interface DatabaseFailure {
  /** A primary code name (SQLITE_BUSY, SQLITE_FULL, ...), when one was reported. */
  code?: string;
  /** What the code means, in plain words. */
  meaning?: string;
  /** The distinct messages of the chain, outermost first. */
  messages: string[];
  /** The statement that failed, when the driver reported it. */
  statement?: string;
  /** Busy clears on its own; a full disk and an oversized value do not. */
  kind: DatabaseFailureKind;
}

interface Link {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  errcode?: unknown;
  statement?: unknown;
  query?: unknown;
  sql?: unknown;
  cause?: unknown;
  data?: unknown;
  error?: unknown;
}

/** The error and what it wraps, at most a few deep, without repeats. */
function chain(error: unknown): Link[] {
  const out: Link[] = [];
  const seen = new Set<unknown>();
  const stack: unknown[] = [error];
  while (stack.length > 0 && out.length < 8) {
    const node = stack.shift();
    if (node === null || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    const link = node as Link;
    out.push(link);
    for (const next of [link.cause, link.data, link.error]) {
      if (next !== undefined && next !== null) stack.push(next);
    }
  }
  return out;
}

const BUSY_TEXT = /locked|busy|in use by another|already exists/i;
const FULL_TEXT = /database or disk is full|disk (?:is )?full|no space|enospc/i;
const TOO_LARGE_TEXT = /too (?:big|large)|string or blob/i;
/** Generic database wording, so a wrapper with no code at all still reads as one. */
const DATABASE_WORD = /sqlite|database|storage is in use|failed to execute statement/i;

/** Whether the text can only be about a database (a file "already exists" is not one). */
function looksLikeDatabase(text: string): boolean {
  return DATABASE_WORD.test(text) || FULL_TEXT.test(text) || TOO_LARGE_TEXT.test(text);
}

/**
 * The SQLite failure inside `error`, or undefined when it isn't one: a driver errcode, a
 * SQLite code or error name, or the database wording the CLIs use must appear somewhere in
 * the chain. `kind` says whether it can clear on its own.
 */
export function databaseFailure(error: unknown): DatabaseFailure | undefined {
  const links = chain(error);
  const messages: string[] = [];
  let code: string | undefined;
  let statement: string | undefined;
  let isDatabase = false;
  const texts: string[] = [];
  for (const link of links) {
    const name = typeof link.name === "string" ? link.name : "";
    const message = typeof link.message === "string" ? link.message : "";
    if (/sqlite/i.test(name)) isDatabase = true;
    if (message) {
      texts.push(message);
      if (!messages.includes(message)) messages.push(message);
    }
    if (typeof link.errcode === "number") {
      isDatabase = true;
      const primary = SQLITE[link.errcode & 0xff];
      code ??= primary?.name ?? `SQLITE_${link.errcode & 0xff}`;
    }
    if (typeof link.code === "string" && /sqlite/i.test(link.code)) {
      isDatabase = true;
      code ??= link.code.toUpperCase();
    }
    if (typeof link.statement === "string") statement ??= link.statement;
    if (typeof link.query === "string") statement ??= link.query;
    if (typeof link.sql === "string") statement ??= link.sql;
  }
  const text = texts.join(" ");
  if (!isDatabase && !looksLikeDatabase(text)) return undefined;
  return {
    ...(code ? { code } : {}),
    ...(code ? { meaning: meaningOf(code) } : {}),
    messages,
    ...(statement ? { statement } : {}),
    kind: kindOf(text, code),
  };
}

/** Busy clears on its own; a full disk and an oversized value do not (they need the user). */
function kindOf(text: string, code: string | undefined): DatabaseFailureKind {
  if (code === "SQLITE_FULL" || FULL_TEXT.test(text)) return "full";
  if (code === "SQLITE_TOOBIG" || TOO_LARGE_TEXT.test(text)) return "too_large";
  if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" || BUSY_TEXT.test(text)) return "busy";
  return "other";
}

function meaningOf(code: string): string | undefined {
  const entry = Object.values(SQLITE).find((e) => e.name === code);
  return entry?.meaning;
}

/**
 * One line for a log or a session's failure reason: the code and what it means, the driver's
 * messages, and the statement (shortened). Undefined when `error` isn't a database failure.
 */
export function describeDatabaseFailure(error: unknown): string | undefined {
  const failure = databaseFailure(error);
  if (!failure) return undefined;
  const head = failure.code
    ? `${failure.code}${failure.meaning ? ` (${failure.meaning})` : ""}`
    : undefined;
  const detail = failure.messages.filter((m) => m !== head).join("; ");
  const statement = failure.statement
    ? `statement: ${failure.statement.length > 300 ? `${failure.statement.slice(0, 297)}...` : failure.statement}`
    : undefined;
  return [head, detail, statement].filter((part): part is string => Boolean(part)).join(" - ");
}

/**
 * `text` with the database failure's detail added when it isn't already there: the reason a
 * session shows keeps the wrapper's words and gains the real code, message and statement.
 */
export function withDatabaseDetail(text: string, error: unknown): string {
  const detail = describeDatabaseFailure(error);
  if (!detail || text.includes(detail)) return text;
  return text ? `${text} [${detail}]` : detail;
}
