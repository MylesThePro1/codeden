import {
  type InboxItem,
  type InboxItemKind,
  InboxSettlement,
  inboxWaitsOnYou,
  isFactoryDecision,
  normalizeInboxQuestion,
} from "@codeden/contracts";

export type InboxFilter = "all" | "asks" | "reviews" | "problems";

/** The inbox section that holds the merged factory questions (§11.1). */
export const FACTORY_QUESTIONS = "factory_questions";

export interface InboxGroup {
  id: InboxItemKind | typeof FACTORY_QUESTIONS;
  title: string;
  items: InboxItem[];
}

const GROUPS: { id: InboxItemKind; title: string; filter: Exclude<InboxFilter, "all"> }[] = [
  { id: "approval", title: "Approvals", filter: "asks" },
  { id: "question", title: "Questions", filter: "asks" },
  { id: "spec_approval", title: "Specs to approve", filter: "asks" },
  { id: "split_proposal", title: "Splits to confirm", filter: "asks" },
  { id: "setup_change", title: "Setup changes", filter: "asks" },
  { id: "pr_review", title: "Pull requests ready", filter: "reviews" },
  { id: "spot_check", title: "Spot-checks", filter: "reviews" },
  { id: "due_warning", title: "Due soon", filter: "reviews" },
  { id: "run_failed", title: "Failed runs", filter: "problems" },
  { id: "cleanup_failed", title: "Worktrees not removed", filter: "problems" },
  { id: "triage", title: "Triage decisions", filter: "asks" },
  { id: "automation_result", title: "Automation results", filter: "reviews" },
  { id: "message", title: "Messages", filter: "reviews" },
];

const priorityRank = { high: 0, normal: 1, low: 2 };

/**
 * Open items grouped by kind (asks first), sorted by priority then newest. Empty groups dropped.
 * Factory decisions are their own group, first under All and Needs an answer, one card per
 * question once merged (`groupFactoryQuestions`); other messages stay under Messages.
 */
export function groupInbox(items: InboxItem[], filter: InboxFilter = "all"): InboxGroup[] {
  const open = items.filter((i) => i.status === "open");
  const groups: InboxGroup[] = GROUPS.filter((g) => filter === "all" || g.filter === filter)
    .map((g) => ({
      id: g.id,
      title: g.title,
      items: open
        .filter((i) => i.kind === g.id && !(g.id === "message" && isFactoryDecision(i)))
        .sort(
          (a, b) =>
            priorityRank[a.priority] - priorityRank[b.priority] ||
            Date.parse(b.createdAt) - Date.parse(a.createdAt),
        ),
    }))
    .filter((g) => g.items.length > 0);
  const questions = open.filter(isFactoryDecision);
  if (questions.length > 0 && (filter === "all" || filter === "asks")) {
    groups.unshift({ id: FACTORY_QUESTIONS, title: "Factory questions", items: questions });
  }
  return groups;
}

/** One factory question, with every open repeat of it from every project merged in. */
export interface FactoryQuestion {
  /** The normalized question (`normalizeInboxQuestion`): what repeats share. */
  key: string;
  /** The one-sentence question, from the newest repeat that needs the user, else the newest. */
  question: string;
  recommendation: string;
  /** The union of the repeats' options, first-come, at most three. */
  options: string[];
  /** Every open decision in the group, newest first. */
  items: InboxItem[];
  /** Those that need the user (flagged, high priority). */
  waiting: InboxItem[];
  /** Those that need nothing ("already decided"): low priority, factory activity. */
  decided: InboxItem[];
}

/**
 * Open factory decisions across projects, grouped by their question, repeats merged
 * (§11.1). Groups that need the user come first, then by newest repeat. One card is shown per
 * group, and answering it answers every repeat.
 */
export function groupFactoryQuestions(items: InboxItem[]): FactoryQuestion[] {
  const grouped = new Map<string, InboxItem[]>();
  for (const item of items) {
    if (item.status !== "open" || !isFactoryDecision(item)) continue;
    const key = normalizeInboxQuestion(item.decision.question);
    const list = grouped.get(key);
    if (list) list.push(item);
    else grouped.set(key, [item]);
  }
  const groups: FactoryQuestion[] = [];
  for (const [key, repeats] of grouped) {
    const sorted = [...repeats].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const waiting = sorted.filter(inboxWaitsOnYou);
    const decided = sorted.filter((i) => !inboxWaitsOnYou(i));
    const lead = waiting[0] ?? sorted[0];
    const decision = lead?.decision;
    if (!lead || !decision) continue;
    const options: string[] = [];
    const seen = new Set<string>();
    for (const repeat of sorted) {
      for (const option of repeat.decision?.options ?? []) {
        const norm = option.trim().toLowerCase();
        if (!norm || seen.has(norm) || options.length >= 3) continue;
        seen.add(norm);
        options.push(option.trim());
      }
    }
    groups.push({
      key,
      question: decision.question,
      recommendation: decision.recommendation,
      options,
      items: sorted,
      waiting,
      decided,
    });
  }
  return groups.sort(
    (a, b) =>
      Number(b.waiting.length > 0) - Number(a.waiting.length > 0) ||
      Date.parse(b.items[0]?.createdAt ?? "") - Date.parse(a.items[0]?.createdAt ?? ""),
  );
}

/**
 * A view's items split for the bulk dismiss (§11.1): the notices it dismisses, and the items that
 * wait on the user (`inboxWaitsOnYou`), which stay. The server applies the same rule.
 */
export function splitForDismiss(items: InboxItem[]): { dismiss: InboxItem[]; stay: InboxItem[] } {
  const dismiss: InboxItem[] = [];
  const stay: InboxItem[] = [];
  for (const item of items) {
    if (item.status !== "open") continue;
    (inboxWaitsOnYou(item) ? stay : dismiss).push(item);
  }
  return { dismiss, stay };
}

/** Count per filter tab. */
export function inboxCounts(items: InboxItem[], conflicts: number): Record<InboxFilter, number> {
  const count = (f: InboxFilter) => groupInbox(items, f).reduce((n, g) => n + g.items.length, 0);
  return {
    all: count("all") + conflicts,
    asks: count("asks") + conflicts,
    reviews: count("reviews"),
    problems: count("problems"),
  };
}

/** Why the item closed without the user ("PR #12 merged", "PM: issue fixed upstream"), if so. */
export function settledNote(item: InboxItem): string | null {
  const r = item.resolution;
  // A factory decision the user answered.
  if (typeof r === "object" && r !== null && !Array.isArray(r) && r.by === "user" && r.answer)
    return `You answered: ${String(r.answer)}`;
  const parsed = InboxSettlement.safeParse(r);
  if (!parsed.success) return null;
  return parsed.data.by === "pm" ? `PM: ${parsed.data.note}` : parsed.data.note;
}
