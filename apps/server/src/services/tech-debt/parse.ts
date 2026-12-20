import { createHash } from "node:crypto";
import type { TechDebtSeverity } from "@codeden/contracts";

/**
 * Parsing of GitHub issue checklists into tech-debt findings (#201). The accepted shape is
 * `- [ ] LOW: file.ts:12 what is wrong`: a checkbox, a severity, then a subject that may
 * start with a file (and line) and the rest as the message. The finding's external id is
 * derived from the line's content, never its position, so editing the list around it or
 * importing the issue again matches the same finding.
 */
export interface ParsedTechDebtLine {
  /** Stable within the source: `checklist-<hash of severity, path, line and message>`. */
  externalId: string;
  severity: TechDebtSeverity;
  /** What is wrong (the message after the file, or the whole subject). */
  title: string;
  /** The checklist line without its checkbox, for context. */
  detail: string;
  path: string | null;
  line: number | null;
  /** The box was ticked when the line was read. */
  checked: boolean;
}

export interface ParsedTechDebtChecklist {
  findings: ParsedTechDebtLine[];
  /** Checklist lines that are not findings (no severity, or nothing after it). */
  ignored: number;
}

const CHECKBOX = /^\s*[-*+]\s*\[([ xX])\]\s*(.*)$/;
const SEVERITY = /^(LOW|MEDIUM|HIGH)\s*:\s*(.+)$/i;
const SUBJECT = /^(\S+?)(?::(\d+))?(?:\s+([\s\S]*))?$/;

/** Parse every checklist line of an issue body; duplicates (same id) collapse to the first. */
export function parseTechDebtChecklist(body: string): ParsedTechDebtChecklist {
  const findings: ParsedTechDebtLine[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  for (const raw of body.split(/\r?\n/)) {
    const box = CHECKBOX.exec(raw);
    if (!box) continue;
    const checked = (box[1] ?? " ").toLowerCase() === "x";
    const rest = (box[2] ?? "").trim();
    const severityMatch = SEVERITY.exec(rest);
    if (!severityMatch) {
      ignored++;
      continue;
    }
    const severity = severityMatch[1]?.toLowerCase() as TechDebtSeverity;
    const subject = (severityMatch[2] ?? "").trim();
    if (!subject) {
      ignored++;
      continue;
    }
    const { path, line, message } = splitSubject(subject);
    if (path && !message) {
      ignored++;
      continue;
    }
    const title = message || subject;
    const externalId = findingId(severity, path, line, title);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    findings.push({ externalId, severity, title, detail: rest, path, line, checked });
  }
  return { findings, ignored };
}

/** Split `path/file.ts:12 the message` into its file, line and message parts. */
function splitSubject(subject: string): {
  path: string | null;
  line: number | null;
  message: string;
} {
  const m = SUBJECT.exec(subject);
  if (!m) return { path: null, line: null, message: subject };
  const token = m[1] ?? "";
  const rest = (m[3] ?? "").trim();
  if (!looksLikePath(token)) return { path: null, line: null, message: subject };
  const line = m[2] ? Number(m[2]) : null;
  return { path: token, line: line && line > 0 ? line : null, message: rest };
}

/** A file path, not a word: it has a folder, a file extension, or both. */
function looksLikePath(token: string): boolean {
  if (token.includes("/") || token.includes("\\")) return true;
  return /^[\w@.-]+\.[A-Za-z0-9]{1,10}$/.test(token);
}

/**
 * The dedupe id of a line. Whitespace is normalized and the checkbox left out, so the id
 * survives reformatting; the content itself is what identifies the finding.
 */
function findingId(
  severity: TechDebtSeverity,
  path: string | null,
  line: number | null,
  title: string,
): string {
  const identity = [severity, path ?? "", line ?? "", title.replace(/\s+/g, " ").trim()].join("|");
  return `checklist-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`;
}
