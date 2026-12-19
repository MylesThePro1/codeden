import type {
  Classification,
  FactoryItem,
  FactoryLoop,
  GithubIssue,
  Project,
  WorkType,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import { classifyIssue, FACTORY_LABEL, TYPE_LABEL } from "./classify";
import type { FactoryContext } from "./context";
import { issueHeld, itemHeld } from "./hold";
import { slugify } from "./policy";
import { maySplit, SPLIT_CHECKED, splitMixedIssue, splitParentOf } from "./split";
import { isTrustedAuthor, trustedLogins } from "./trust";

/**
 * Intake and "Identify type" (§10.1): issues opened on GitHub become work items. Issues by
 * trusted authors are classified as a bug, a feature or a docs change and queued for an agent;
 * issues by anyone else are listed as ignored and nothing runs on them (no model call either)
 * until a person lets them in. A failed check on the default branch becomes a bug by itself.
 */

export { FACTORY_LABEL } from "./classify";

/** Classifications per tick (each may call the utility model). */
const CLASSIFY_PER_TICK = 3;

/** What each pipeline does next, for the comment on the issue. */
const NEXT_STEPS: Record<WorkType, string> = {
  bug: "Reproduce → Create fix → Review fix → Merge",
  feature: "Analyze → Implement → Review → Merge",
  docs: "Implement docs change → Merge",
};

/**
 * The due date an issue body carries (#31): a `Due: YYYY-MM-DD` line (its end-of-day, local time)
 * or a `Due: <ISO datetime>` line, whichever comes first in the body. Null when there is none, or
 * it doesn't parse (including a day that doesn't exist, like February 30th).
 */
export function parseIssueDueAt(body: string | null | undefined): string | null {
  const line = (body ?? "").match(/^\s*(?:[-*]\s*)?Due\s*:\s*(\S.*)$/im);
  const value = line?.[1]?.trim();
  if (!value) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const end = new Date(y, m - 1, d, 23, 59, 59, 999);
    // A day that doesn't exist rolls over into the next month; refuse it instead.
    if (end.getFullYear() !== y || end.getMonth() !== m - 1 || end.getDate() !== d) return null;
    return end.toISOString();
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** A work key for an item without an issue yet. */
export function candidateWorkKey(title: string): string {
  return `factory:${slugify(title)}`;
}

/**
 * Whether intake takes an issue in once nothing holds it back: it was opened after the factory
 * was switched on, or labelled for it.
 */
export function takenIn(loop: FactoryLoop, issue: GithubIssue): boolean {
  // GitHub timestamps have second precision and clocks drift: allow a minute of slack.
  const since = loop.enabledAt ? Date.parse(loop.enabledAt) - 60_000 : Number.POSITIVE_INFINITY;
  const opened = issue.createdAt ? Date.parse(issue.createdAt) : 0;
  return issue.labels.includes(FACTORY_LABEL) || opened >= since;
}

/** Issues a person handed over from the work queue: taken in whatever their age. */
export interface IntakeOptions {
  force?: ReadonlySet<number>;
}

/**
 * New issues (opened after the factory was switched on, or labelled for it) become items:
 * trusted ones wait to be classified, untrusted ones are ignored. While the account CodeDen
 * uses on GitHub is unknown, issues by authors not listed by name wait for the next tick
 * rather than being ignored by mistake. A held issue (`hold.ts`) isn't taken in until released.
 * `force` takes named issues in even when they were opened before the factory was switched on
 * (the work queue's Start in factory); a hold still wins.
 */
export async function intakeIssues(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  opts: IntakeOptions = {},
): Promise<FactoryLoop> {
  const items = ctx.store.items(project.id);
  const known = new Set(items.flatMap((i) => (i.issue ? [i.issue.number] : [])));
  const openIssues = ctx.github.openIssues(project.id);
  const open = new Set(openIssues.map((i) => i.number));
  const fresh = openIssues.filter(
    (issue) =>
      !known.has(issue.number) &&
      !issueHeld(issue) &&
      (opts.force?.has(issue.number) === true || takenIn(loop, issue)),
  );
  const ignored = items.filter((i) => i.stage === "ignored");
  if (fresh.length === 0 && ignored.length === 0) return loop;
  const viewer = await ctx.github.viewerLogin().catch(() => null);
  const trusted = trustedLogins(project.factoryLimits, viewer);

  for (const issue of fresh.sort((a, b) => a.number - b.number)) {
    const ok = isTrustedAuthor(issue.author, trusted);
    if (!ok && viewer === null) continue;
    const by = issue.author ? `@${issue.author}` : "an unknown author";
    // An orphaned split child (its issue was filed but its item never recorded, e.g. a crash in
    // between) is adopted under its parent's trust and author, not trusted as factory-authored
    // work — an admitted parent's child must not upgrade by taking this path (`split.ts`).
    const parentId = splitParentOf(issue.body);
    const parent = parentId ? ctx.store.item(parentId) : undefined;
    const splitParent = parent?.projectId === project.id ? parent : undefined;
    ctx.store.createItem({
      projectId: project.id,
      workKey: `issue:${issue.number}`,
      title: issue.title,
      summary: (issue.body ?? "").slice(0, 8_000),
      source: "issue",
      stage: splitParent ? "candidate" : ok ? "candidate" : "ignored",
      trust: splitParent ? splitParent.trust : ok ? "trusted" : "untrusted",
      author: splitParent ? splitParent.author : issue.author,
      ...(splitParent
        ? {
            admittedBy: splitParent.admittedBy,
            parentItemId: splitParent.id,
            nudges: { [SPLIT_CHECKED]: ctx.now().toISOString() },
            note: splitParent.issue ? `Split from #${splitParent.issue.number}` : null,
          }
        : {}),
      // A `Due:` line in the issue sets its deadline; the owner can change or clear it later.
      dueAt: parseIssueDueAt(issue.body),
      issue: { number: issue.number, url: issue.url, title: issue.title },
      reason: splitParent || ok ? null : `Opened by ${by}, who is not a trusted author`,
    });
  }

  // Someone added the author to the trusted list since, or the issue was closed meanwhile.
  for (const item of ignored) {
    const closed =
      item.issue !== null &&
      !open.has(item.issue.number) &&
      ctx.github.issue(project.id, item.issue.number)?.state === "closed";
    if (closed) {
      ctx.store.updateItem(item.id, (i) => ({
        ...i,
        stage: "rejected",
        reason: "The issue was closed on GitHub",
        finishedAt: ctx.now().toISOString(),
      }));
    } else if (isTrustedAuthor(item.author, trusted)) {
      ctx.store.updateItem(item.id, (i) => ({
        ...i,
        stage: "candidate",
        trust: "trusted",
        reason: null,
        note: `@${i.author} is now a trusted author`,
      }));
    }
  }
  return loop;
}

/**
 * Classify waiting items (oldest first, a few per tick) and queue them for an agent. A held one
 * (`hold.ts`) is parked: no model call until it is released.
 */
export async function classifyPending(ctx: FactoryContext, project: Project): Promise<void> {
  const pending = ctx.store
    .items(project.id, ["candidate"])
    .filter((i) => i.trust !== "untrusted" && !itemHeld(ctx, i))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, CLASSIFY_PER_TICK);
  for (const item of pending) {
    try {
      await classifyOne(ctx, project, item);
    } catch (error) {
      ctx.log?.(`factory: classify ${item.id}: ${errorMessage(error)}`);
      ctx.store.updateItem(item.id, (i) => ({
        ...i,
        note: `Classification failed: ${errorMessage(error)}`,
      }));
    }
  }
}

async function classifyOne(ctx: FactoryContext, project: Project, item: FactoryItem) {
  const labels = item.issue ? (ctx.github.issue(project.id, item.issue.number)?.labels ?? []) : [];
  const classification = await classifyIssue(
    { title: item.title, body: item.summary, labels },
    (system, prompt) => ctx.complete("factory classification", system, prompt),
    ctx.now(),
  );
  const { type } = classification;
  const issue = item.issue ?? (await createIssueFor(ctx, project, item, type));
  // A mixed issue planned into typed children (`split.ts`): the parent only tracks them, so it
  // is queued as a tracker and hears about its children instead of a pipeline. A filing failure
  // throws before the parent is queued, so identification retries and reuses filed children.
  const tuning = ctx.store.loopOrNew(project.id, ctx.now()).tuning;
  if (tuning.splitIssues !== "keep" && maySplit(ctx, item)) {
    const split = await splitMixedIssue(ctx, project, tuning, item, classification);
    if (split) return;
  }
  const updated = ctx.store.updateItem(item.id, (i) => ({
    ...i,
    stage: "backlog",
    type,
    classification,
    issue,
    workKey: issue ? `issue:${issue.number}` : i.workKey,
    note: null,
  }));
  // A new issue already says what it is; an existing one hears it in a comment.
  if (item.issue) await announceType(ctx, project.id, updated, classification);
}

/** Label the issue with its type and say on it which pipeline it goes down. */
export async function announceType(
  ctx: FactoryContext,
  projectId: string,
  item: FactoryItem,
  classification: Classification,
): Promise<void> {
  if (!item.issue) return;
  const { type } = classification;
  await ctx.github
    .labelIssue(projectId, item.issue.number, [FACTORY_LABEL, TYPE_LABEL[type]])
    .catch(() => undefined);
  const why: Record<Classification["by"], string> = {
    label: "from its label",
    model: `${classification.confidence} confidence`,
    heuristic: "from its wording",
    scout: "by the scout",
    system: "by CodeDen",
    user: "by a maintainer",
    pm: "by the project manager",
  };
  await ctx.github
    .comment(
      projectId,
      item.issue.number,
      [
        `**CodeDen software factory**: classified as a **${type}** (${why[classification.by]}). ${classification.rationale}`,
        "",
        `Next: ${NEXT_STEPS[type]}.${item.trust === "admitted" ? " This issue was let in by hand, so a person merges the result." : ""}`,
      ].join("\n"),
    )
    .catch((error: unknown) => ctx.log?.(`factory: comment: ${errorMessage(error)}`));
}

/** Items without an issue (from before 0.6) get one, so all work is traceable on GitHub. */
async function createIssueFor(
  ctx: FactoryContext,
  project: Project,
  item: FactoryItem,
  type: WorkType,
) {
  const criteria = item.acceptanceCriteria;
  return ctx.github
    .createIssue(project.id, {
      title: item.title,
      body: [
        item.summary,
        ...(criteria.length
          ? ["", "## Acceptance criteria", ...criteria.map((c) => `- [ ] ${c}`)]
          : []),
        "",
        `_Filed by the CodeDen factory (${item.source}). Pipeline: ${NEXT_STEPS[type]}._`,
        `<!-- codeden:factory item=${item.id} -->`,
      ].join("\n"),
      labels: [FACTORY_LABEL, TYPE_LABEL[type]],
    })
    .catch((error: unknown) => {
      ctx.log?.(`factory: creating the issue for ${item.id}: ${errorMessage(error)}`);
      return null;
    });
}

/** A failed check on the default branch becomes a bug, already reproduced (once per commit). */
export async function intakeFailedChecks(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
): Promise<FactoryLoop> {
  // Regressions after factory merges are handled by the watch step.
  if (ctx.store.items(project.id, ["watching"]).length > 0) return loop;
  const head = await ctx.mainCi.head(ctx.github, project.id);
  if (!head) return loop;
  if (head.checks !== "failure" || loop.seenFailedShas.includes(head.sha)) return loop;
  const failing = head.failed.join(", ") || "CI";
  const at = ctx.now().toISOString();
  const title = `Fix failing ${failing} on the default branch`.slice(0, 200);
  const criteria = [`${failing} passes on the default branch`];
  const issue = await ctx.github
    .createIssue(project.id, {
      title,
      body: [
        `Checks fail on \`${head.sha}\`: ${failing}.`,
        "",
        "## Acceptance criteria",
        ...criteria.map((c) => `- [ ] ${c}`),
        "",
        `_Found by the CodeDen factory. Pipeline: ${NEXT_STEPS.bug}._`,
      ].join("\n"),
      labels: [FACTORY_LABEL, TYPE_LABEL.bug],
    })
    .catch(() => null);
  ctx.store.createItem({
    projectId: project.id,
    workKey: issue ? `issue:${issue.number}` : `factory:fix-main-${head.sha.slice(0, 7)}`,
    title,
    summary: `Checks failing on ${head.sha}: ${failing}.`,
    source: "failed_check",
    area: "bugs",
    acceptanceCriteria: criteria,
    stage: "backlog",
    type: "bug",
    classification: {
      type: "bug",
      confidence: "high",
      rationale: "A check fails on the default branch.",
      by: "system",
      at,
    },
    investigation: {
      kind: "reproduction",
      outcome: "reproduced",
      summary: `${failing} fails on the default branch (${head.sha.slice(0, 7)}).`,
      details: `Run ${failing} on the default branch and read its log.`,
      testPath: null,
      at,
    },
    issue,
    score: 0.9,
  });
  return { ...loop, seenFailedShas: [...loop.seenFailedShas, head.sha].slice(-20) };
}
