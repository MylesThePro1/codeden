import { estimateTokens, THREAD_ATTACH_MAX_CHARS, THREAD_ATTACH_MAX_TOKENS } from "./thread-attach";

/** Most tokens one referenced issue body may hold (estimated at ~4 chars per token). */
export const ITEM_REFERENCE_MAX_TOKENS = THREAD_ATTACH_MAX_TOKENS;
/** The character cap behind {@link ITEM_REFERENCE_MAX_TOKENS}. */
export const ITEM_REFERENCE_MAX_CHARS = THREAD_ATTACH_MAX_CHARS;
/** Most issue and pull request candidates a `#` query offers. */
export const ITEM_SUGGESTION_LIMIT = 8;

export interface WorkItemCandidate {
  kind: "issue" | "pr";
  projectId: string;
  number: number;
  title: string;
  state: string;
  url: string;
}

export interface ItemBodyExcerpt {
  text: string;
  /** The body was longer than the cap: the excerpt keeps its beginning. */
  truncated: boolean;
  /** Characters in the full body, before capping. */
  totalChars: number;
}

const titleOf = (title: string) => title.replace(/[\r\n]+/g, " ").trim() || "Untitled";

const titleIncludes = (c: WorkItemCandidate, q: string) => c.title.toLowerCase().includes(q);
const titleStartsWith = (c: WorkItemCandidate, q: string) => c.title.toLowerCase().startsWith(q);
const numberStartsWith = (c: WorkItemCandidate, q: string) => String(c.number).startsWith(q);

/**
 * The candidates for typing `#<query>`: items whose number starts with the query first, then
 * items whose title contains it, sorted by number or title respectively. Capped at 8.
 */
export function rankItemCandidates(
  candidates: readonly WorkItemCandidate[],
  query: string,
  limit = ITEM_SUGGESTION_LIMIT,
): WorkItemCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [...candidates]
      .sort((a, b) => a.number - b.number || a.title.localeCompare(b.title))
      .slice(0, limit);
  }
  const matches = candidates.filter(
    (c) => numberStartsWith(c, q) || titleIncludes(c, q) || titleStartsWith(c, q),
  );
  return matches
    .sort((a, b) => {
      const an = numberStartsWith(a, q) ? 0 : 1;
      const bn = numberStartsWith(b, q) ? 0 : 1;
      if (an !== bn) return an - bn;
      if (an === 0) return a.number - b.number || a.title.localeCompare(b.title);
      const at = titleStartsWith(a, q) ? 0 : 1;
      const bt = titleStartsWith(b, q) ? 0 : 1;
      if (at !== bt) return at - bt;
      return a.title.localeCompare(b.title) || a.number - b.number;
    })
    .slice(0, limit);
}

/** Delimiter lines in a body become plain text, so an excerpt cannot forge a block end. */
function sanitizeBody(text: string): string {
  return text.replace(/^--- .*referenced .*$/gim, "---");
}

/**
 * A bounded excerpt of an issue body: the beginning of the text, capped at the same ~2000-token
 * budget as an attached thread excerpt.
 */
export function itemBodyExcerpt(
  body: string | null | undefined,
  maxChars = ITEM_REFERENCE_MAX_CHARS,
): ItemBodyExcerpt {
  const joined = sanitizeBody((body ?? "").trim());
  if (joined.length <= maxChars) {
    return { text: joined, truncated: false, totalChars: joined.length };
  }
  let head = joined.slice(0, maxChars);
  const lastBreak = head.lastIndexOf("\n");
  if (lastBreak > maxChars / 2) head = head.slice(0, lastBreak);
  return { text: head.trimEnd(), truncated: true, totalChars: joined.length };
}

/**
 * The delimited, editable reference block a picked `#` item inserts: number, title, state and
 * link, plus a bounded body excerpt for an issue.
 */
export function formatItemReference(candidate: WorkItemCandidate, body?: string | null): string {
  const label = candidate.kind === "issue" ? "issue" : "pull request";
  const lines = [
    `--- Referenced ${label} #${candidate.number}: ${titleOf(candidate.title)} ---`,
    `State: ${candidate.state}`,
    `Link: ${candidate.url}`,
  ];
  if (candidate.kind === "issue") {
    const excerpt = itemBodyExcerpt(body);
    if (excerpt.text) {
      lines.push("", "Body:", excerpt.text);
      if (excerpt.truncated) {
        lines.push(
          `[Truncated: body excerpt limited to ~${ITEM_REFERENCE_MAX_TOKENS} tokens ` +
            `(${estimateTokens(excerpt.text)} shown of ~${Math.ceil(excerpt.totalChars / 4)} tokens). ` +
            `Open the issue for the full text: ${candidate.url}]`,
        );
      }
    }
  }
  lines.push(`--- End referenced ${label} ---`);
  return lines.join("\n");
}
