import { createHash } from "node:crypto";
import { Timestamp } from "@codeden/contracts";

/**
 * Parsing of a source checklist into tech-debt findings (#201). The source is an issue body
 * whose LOW review lines are checkboxes:
 *
 *   - [ ] LOW: apps/web/src/foo.tsx:12 the button has no focus ring | receipt: pnpm test | pr: #91
 *
 * A line's external id is the id in its trailing `<!-- codeden:tech-debt <id> -->` marker when
 * one is there (so a rewritten line keeps its identity), else a hash of the issue reference and
 * the normalized line. Importing is idempotent because the id depends on content, never on the
 * line's position.
 */

export interface IssueFinding {
  externalId: string;
  /** `path/file.ts:12`, where the finding is. */
  location: string;
  text: string;
  receipt: string | null;
  pr: string | null;
  date: Timestamp | null;
  /** The checkbox is ticked: the source says it is already fixed. */
  done: boolean;
}

export interface IssueChecklist {
  findings: IssueFinding[];
  /** Checkbox lines that were not LOW findings (or did not parse). */
  ignored: number;
}

const checkbox = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const marker = /<!--\s*codeden:tech-debt\s+([A-Za-z0-9_-]{8,128})\s*-->\s*$/i;
const low = /^(?:\*\*LOW\*\*|\[LOW\]|LOW)\b\s*[:.\-–—]?\s*/i;
const location = /^`?([^\s`]+:\d+(?:-\d+)?)`?\s*[:.\-–—]?\s+/;
const metadata = /\s+\|\s+(?=(?:receipt|date|pr)\s*:)/i;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

/** The findings in one issue body, and how many checkbox lines were not findings. */
export function parseIssueChecklist(body: string, issueRef: string): IssueChecklist {
  const findings: IssueFinding[] = [];
  let ignored = 0;
  for (const line of body.split(/\r?\n/)) {
    const box = checkbox.exec(line);
    if (!box) continue;
    const content = (box[2] ?? "").trimEnd();
    const markerId = marker.exec(content)?.[1];
    const withoutMarker = content.replace(marker, "").trimEnd();
    const lowMatch = low.exec(withoutMarker);
    const where = lowMatch ? location.exec(withoutMarker.slice(lowMatch[0].length)) : null;
    if (!lowMatch || !where) {
      ignored++;
      continue;
    }
    const rest = withoutMarker.slice(lowMatch[0].length + where[0].length);
    const [head = "", ...fields] = rest.split(metadata);
    const text = head.trim();
    const meta = new Map<string, string>();
    for (const field of fields) {
      const colon = field.indexOf(":");
      if (colon > 0)
        meta.set(field.slice(0, colon).trim().toLowerCase(), field.slice(colon + 1).trim());
    }
    const locationText = where[1] ?? "";
    const date = parseDate(meta.get("date"));
    if (!text || locationText.length > 500 || text.length > 4000) {
      ignored++;
      continue;
    }
    findings.push({
      externalId:
        markerId ?? hash(`${issueRef.toLowerCase()}\n${normalize(withoutMarker)}`),
      location: locationText,
      text,
      receipt: meta.get("receipt") || null,
      pr: meta.get("pr") || null,
      date,
      done: box[1] !== " ",
    });
  }
  return { findings, ignored };
}

/** A `YYYY-MM-DD` date becomes UTC midnight; anything else must be a full ISO timestamp. */
function parseDate(value: string | undefined): Timestamp | null {
  if (!value) return null;
  const candidate = dateOnly.test(value) ? `${value}T00:00:00.000Z` : value;
  return Timestamp.safeParse(candidate).data ?? null;
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
