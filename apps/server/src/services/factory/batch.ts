import {
  checksPassed,
  type FactoryItem,
  type FactoryLoop,
  type MergeBatch,
  type Project,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import { readProjectConfig } from "../projects/project-config";
import { approvalCovers, withSeenDiff, withVerdictHead } from "./approval";
import type { FactoryContext } from "./context";
import {
  type ClashGroup,
  clashGroups,
  clashLabel,
  fastMergeVerdict,
  sharedClashGroup,
  withMainCi,
} from "./fast-merge";
import type { FactoryPr, MainSince } from "./github-port";
import { autoMerge, githubRefused, prDecidedOutside } from "./merge";
import { changedPaths, clearFailures, mayMerge } from "./policy";
import {
  act,
  afterMerge,
  failed,
  isRebasing,
  isRetesting,
  isUpdating,
  MERGE_QUEUED,
  mergeQueue,
  note,
  oneAtATime,
  ownerHolds,
  UPDATE_NOTE,
  updateWithMain,
} from "./queue";
import type { QueuePass } from "./queue-pass";
import {
  baseBranchOf,
  NO_BATCH,
  QUEUE_UPDATED,
  STRICT,
  trackedHead,
  trackHead,
  UPDATE,
} from "./rebase";
import { mayAutoMerge } from "./trust";
import { advanceVerifying } from "./verify";

/**
 * Batched merge-queue re-tests (§10.1, *Batched merge-queue re-tests*, #599): an opt-in project
 * setting, `batchedRetests` in `.codeden/project.json` (off by default), lets the merge queue
 * stack ready pull requests with the same re-test reason and test them in one CI run on the
 * stack head. It applies only to the re-test path; the fast path and up-to-date merges are
 * untouched, and revert pull requests are never batched.
 *
 * `queue-pass.ts` calls `advanceBatchedQueue` instead of its per-PR pass when the setting is on.
 * The per-PR path stays byte-for-byte unchanged when it is off.
 */

/** Normalized re-test reasons a stack shares. */
export type BatchReason =
  | "clash:dependencies"
  | "clash:migrations"
  | "strict"
  | "hold"
  | "protection"
  | "merge-state"
  | "incomplete-compare";

/** Whether the project opted in to batched merge-queue re-tests (its own `.codeden/project.json`). */
export function batchedRetestsEnabled(project: Project): boolean {
  try {
    return readProjectConfig(project.path)?.batchedRetests === true;
  } catch {
    // An unreadable project config never switches the queue to a new path.
    return false;
  }
}

/** How a batch reason reads in a note. */
function reasonLabel(reason: string): string {
  switch (reason) {
    case "clash:dependencies":
      return "dependency changes";
    case "clash:migrations":
      return "database migrations";
    case "strict":
      return "strict merge policy";
    case "hold":
      return "CI on main is red";
    case "protection":
      return "branch protection";
    case "merge-state":
      return "GitHub's merge state";
    case "incomplete-compare":
      return "too many changed files";
    default:
      return reason;
  }
}

/** The note while a batch waits for CI on its stack head. */
function pendingBatchNote(size: number, branch: string, reason: string): string {
  return `Re-testing as a batch of ${size} against ${branch} (${reasonLabel(reason)}): CI runs on the stack head`;
}

/** The note once the batch's PR merges on the stack's green CI run. */
function finalBatchNote(batch: Pick<MergeBatch, "size" | "reason">, branch: string): string {
  return `Re-tested as a batch of ${batch.size} against ${branch} (${reasonLabel(batch.reason)})`;
}

interface BatchItem {
  item: FactoryItem;
  batch: MergeBatch;
  pr?: FactoryPr;
}

interface Candidate {
  item: FactoryItem;
  pr: FactoryPr;
  key: BatchReason;
  why: string | null;
  main: MainSince;
}

const queued = (item: FactoryItem, project: Project): boolean =>
  item.stage === "verifying" &&
  Boolean(item.pr) &&
  Boolean(item.nudges[MERGE_QUEUED]) &&
  mayAutoMerge(item, project.factoryLimits);

function noteIfChanged(ctx: FactoryContext, item: FactoryItem, text: string): void {
  if (item.note === text) return;
  note(ctx, item, text);
}

/** Whether a PR's current head passed, failed or is still running its CI (`none` per item). */
function checkState(pr: FactoryPr, item: FactoryItem): "success" | "failure" | "pending" {
  if (pr.checks === "success") return "success";
  if (pr.checks === "failure") return "failure";
  if (pr.checks === "pending") return "pending";
  // `none` is allowed only when the item's CI check was skipped, like `act` allows it.
  return item.checks.find((c) => c.name === "ci")?.state === "skipped" ? "success" : "pending";
}

/** Every verifying item with a batch, grouped by batch id, sorted bottom first. */
function batchMembers(ctx: FactoryContext, project: Project, id: string): BatchItem[] {
  return ctx.store
    .items(project.id, ["verifying"])
    .filter((item) => item.mergeBatch?.id === id)
    .map((item) => ({ item, batch: item.mergeBatch as MergeBatch }))
    .sort((a, b) => a.batch.position - b.batch.position);
}

/**
 * One pass over the queue with batched re-tests on. Batches in flight are advanced first
 * (stack building, CI gate, merge in order, red fallback); then the rest of the queue acts as
 * before, except ready PRs that need the same re-test form a stack.
 */
export async function advanceBatchedQueue(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  pass: QueuePass,
  verified: FactoryItem[],
): Promise<FactoryLoop> {
  if (pass.heldAt || !verified.length) return loop;
  const branch = baseBranchOf(project);
  const queue = mergeQueue(ctx, project, verified);
  const handled = new Set<string>();
  const activeIds = new Set<string>();
  for (const v of verified) {
    const id = v.mergeBatch?.id ?? ctx.store.item(v.id)?.mergeBatch?.id;
    if (id) activeIds.add(id);
  }
  const advance = async (id: string): Promise<boolean> => {
    pass.batches.add(id);
    const members = batchMembers(ctx, project, id);
    if (!members.length) return false;
    for (const m of members) handled.add(m.item.id);
    // A batch waits in the queue at its members' place (reverts ahead of it go first).
    const result = await advanceBatch(ctx, project, loop, pass, branch, id, members);
    loop = result.loop;
    if (result.hold) {
      pass.heldAt ??= members[0]?.item.id;
      return true;
    }
    return Boolean(pass.heldAt);
  };

  // 1. The queue in order: batches in flight advance at their members' place; reverts and
  // other PRs act as before; ready PRs needing a re-test are collected by reason.
  const candidates: Array<Candidate & { groups: Set<ClashGroup> }> = [];
  const candidateIds = new Set<string>();
  for (const item of queue) {
    if (item.mergeBatch && !pass.batches.has(item.mergeBatch.id)) {
      if (await advance(item.mergeBatch.id)) return loop;
      continue;
    }
    if (handled.has(item.id)) continue;
    if (!item.pr || isRebasing(item)) continue;
    const groups = clashGroups(ctx.prFiles.get(project.id, item.pr.number) ?? []);
    if (!checksPassed(item)) {
      if (!isRetesting(item)) continue;
      if (isUpdating(item) && !UPDATE_NOTE.test(item.note ?? ""))
        note(ctx, item, `Updating it with ${branch}`);
      if (oneAtATime(ctx, project, loop)) {
        pass.heldAt = item.id;
        return loop;
      }
      pass.ahead.push({ item, groups });
      continue;
    }
    if (item.source !== "revert") {
      const held =
        loop.state === "paused"
          ? "Checks passed; waiting while the loop is paused"
          : !mayMerge(loop.mergesToday, project.factoryLimits)
            ? "Checks passed; the daily merge limit is reached"
            : null;
      if (held) {
        note(ctx, item, held);
        pass.heldAt = item.id;
        return loop;
      }
      // A revert or other PR already ahead of it with the same clash files keeps its turn:
      // the PR waits behind it as in the per-PR queue, then joins a batch once it is gone.
      const blocker = pass.ahead.find(
        (a) => !candidateIds.has(a.item.id) && sharedClashGroup(a.groups, groups),
      );
      if (blocker) {
        const kind = sharedClashGroup(blocker.groups, groups) as ClashGroup;
        note(
          ctx,
          item,
          `Every check passed; merges after #${blocker.item.pr?.number ?? "?"} (both change ${clashLabel(kind)}, so it is tested on top of it)`,
        );
        pass.ahead.push({ item, groups });
        continue;
      }
      const probe = await probeRetest(ctx, project, loop, item, pass);
      loop = probe.loop;
      if (probe.candidate) {
        candidateIds.add(item.id);
        candidates.push({ ...probe.candidate, groups });
        pass.ahead.push({ item, groups });
        continue;
      }
    }
    const shared = pass.ahead.find((a) => sharedClashGroup(a.groups, groups));
    if (shared) {
      const kind = sharedClashGroup(shared.groups, groups) as ClashGroup;
      note(
        ctx,
        item,
        `Every check passed; merges after #${shared.item.pr?.number ?? "?"} (both change ${clashLabel(kind)}, so it is tested on top of it)`,
      );
      pass.ahead.push({ item, groups });
      continue;
    }
    const step = await runAct(ctx, project, loop, item, pass);
    loop = step.loop;
    if (step.did === "merged" || step.did === "conflict") continue;
    if (oneAtATime(ctx, project, loop)) {
      pass.heldAt = item.id;
      return loop;
    }
    if (step.did !== "nothing") pass.ahead.push({ item, groups });
  }

  // Any batch whose member left the queue (auto-merge off, stage changed) is invalidated too.
  for (const id of activeIds) {
    if (pass.batches.has(id)) continue;
    if (await advance(id)) return loop;
  }

  // 2. Form stacks for matching reasons; a lone candidate keeps the existing per-PR path.
  const byKey = new Map<string, Array<Candidate & { groups: Set<ClashGroup> }>>();
  for (const cand of candidates) {
    const list = byKey.get(cand.key) ?? [];
    list.push(cand);
    byKey.set(cand.key, list);
  }
  for (const group of byKey.values()) {
    if (group.length >= 2) {
      const result = await formBatch(ctx, project, loop, pass, branch, group);
      loop = result.loop;
      if (pass.heldAt) return loop;
      if (result.started && oneAtATime(ctx, project, loop)) {
        pass.heldAt ??= group[0]?.item.id;
        return loop;
      }
      continue;
    }
    const cand = group[0];
    if (!cand) continue;
    const item = ctx.store.item(cand.item.id) ?? cand.item;
    if (item.stage !== "verifying" || !item.pr) continue;
    const step = await runAct(ctx, project, loop, item, pass);
    loop = step.loop;
    if (step.did === "merged" || step.did === "conflict") continue;
    if (oneAtATime(ctx, project, loop)) {
      pass.heldAt = item.id;
      return loop;
    }
  }
  return loop;
}

/** What `act` (the existing per-PR queue step) did for one item, with conflict repair. */
async function runAct(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
  pass: QueuePass,
): Promise<{ loop: FactoryLoop; did: string }> {
  let step = await act(ctx, project, loop, item, pass);
  // A push or an outside merge can leave even the first PR unsettled. Share the retry budget
  // across the pass, never multiply it by queue depth.
  while (step.did === "unsettled" && pass.waits > 0) {
    pass.waits--;
    await ctx.settle();
    step = await act(ctx, project, step.loop, ctx.store.item(item.id) ?? item, pass);
  }
  let next = step.loop;
  if (
    step.did === "unsettled" &&
    ctx.now().getTime() - Date.parse(item.nudges[MERGE_QUEUED] ?? "") < 60_000
  )
    ctx.recheckSoon?.(project.id);
  if (step.did === "conflict") {
    // A preceding merge can invalidate a PR verified seconds ago. Use the usual repair path
    // now, including review obligations and slot limits.
    const current = ctx.store.item(item.id);
    if (current?.stage === "verifying" && current.pr?.number === step.pr.ref.number) {
      try {
        next = await advanceVerifying(ctx, project, next, current, { pr: step.pr });
      } catch (error) {
        note(ctx, current, `Could not start conflict resolution: ${errorMessage(error)}`);
      }
    }
    return { loop: next, did: "conflict" };
  }
  return { loop: next, did: step.did };
}

/**
 * Whether a ready PR must be re-tested first, and why. Null when it does not need a re-test
 * (up to date, fast-mergeable, or not ready): the caller then runs the existing per-PR step
 * for it, which does any notes and side effects.
 */
async function probeRetest(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  item: FactoryItem,
  pass: QueuePass,
): Promise<{ loop: FactoryLoop; candidate: Candidate | null }> {
  if (!item.pr) return { loop, candidate: null };
  if (ctx.settings.get().factory.killSwitch || ctx.projects.get(project.id).killSwitch)
    return { loop, candidate: null };
  const seen = trackedHead(item);
  if (!seen) return { loop, candidate: null };
  // A head marked for an individual re-test never joins a batch.
  if (item.nudges[`${NO_BATCH}${seen}`]) return { loop, candidate: null };
  // An update already asked for this head is the existing per-PR path's to carry on.
  if (item.nudges[`${UPDATE}${seen}`]) return { loop, candidate: null };
  let pr: FactoryPr;
  try {
    pr = await ctx.github.prDetails(project.id, item.pr.number);
  } catch {
    return { loop, candidate: null };
  }
  if (pr.ref.state !== "open" || pr.mergeState === "draft") return { loop, candidate: null };
  const sha = pr.headSha;
  if (!sha || sha !== seen) return { loop, candidate: null };
  if (pr.mergeable !== "mergeable") return { loop, candidate: null };
  if (!approvalCovers(item, sha)) return { loop, candidate: null };
  if (checkState(pr, item) !== "success") return { loop, candidate: null };
  if (pr.checks === "none" && loop.tuning.requireCi) return { loop, candidate: null };
  try {
    const read = await ctx.github.ownerComment(
      project.id,
      pr.ref.number,
      item.issue?.number ?? null,
      sha,
    );
    const comment = read.comment;
    if (comment && (!read.headAt || Date.parse(comment.at) > Date.parse(read.headAt)))
      return { loop, candidate: null };
  } catch {
    return { loop, candidate: null };
  }
  let main: MainSince;
  try {
    main = await ctx.github.mainSince(project.id, pr.ref.number, sha);
  } catch {
    return { loop, candidate: null };
  }
  if (main.behind === 0) return { loop, candidate: null };
  const branch = baseBranchOf(project);
  // The strict policy always re-tests; a fast merge GitHub already refused for being behind
  // takes the same path.
  if (project.factoryLimits.mergePolicy === "strict")
    return { loop, candidate: { item, pr, key: "strict", why: null, main } };
  if (item.nudges[`${STRICT}${sha}`])
    return {
      loop,
      candidate: { item, pr, key: "strict", why: "GitHub refused to merge it on its own CI", main },
    };
  if (pass.mainCi === "unread") {
    const read = await withMainCi(ctx, project, loop, branch);
    pass.mainCi = read ? "read" : "unreadable";
    if (read) loop = read;
  }
  if (pass.mainCi === "unreadable") return { loop, candidate: null };
  const verdict = fastMergeVerdict({ branch, hold: loop.fastMergeHold, pr, main });
  if (verdict.fast) return { loop, candidate: null };
  let key: BatchReason;
  if (verdict.protection) key = "protection";
  else if (loop.fastMergeHold) key = "hold";
  else if (/^GitHub reports its merge state as /.test(verdict.reason)) key = "merge-state";
  else if (/^too many changed files/.test(verdict.reason)) key = "incomplete-compare";
  else {
    const group = sharedClashGroup(clashGroups(changedPaths(pr)), clashGroups(main.files));
    key = group === "migrations" ? "clash:migrations" : "clash:dependencies";
  }
  return { loop, candidate: { item, pr, key, why: verdict.reason, main } };
}

/**
 * Turn a group of ready PRs with the same re-test reason into one ordered stack, oldest first,
 * and start bringing its bottom PR up to date and the others on top of it.
 */
async function formBatch(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  pass: QueuePass,
  branch: string,
  group: Candidate[],
): Promise<{ loop: FactoryLoop; started: boolean }> {
  const ready: Candidate[] = [];
  for (const cand of group) {
    const item = ctx.store.item(cand.item.id);
    if (item?.stage === "verifying" && item.pr?.number === cand.pr.ref.number) {
      ready.push({ ...cand, item });
    }
  }
  if (ready.length < 2) {
    let next = loop;
    for (const cand of ready) {
      const item = ctx.store.item(cand.item.id) ?? cand.item;
      if (item.stage !== "verifying" || !item.pr) continue;
      const step = await runAct(ctx, project, next, item, pass);
      next = step.loop;
      if (step.did === "merged" || step.did === "conflict") continue;
      if (oneAtATime(ctx, project, next)) {
        pass.heldAt = item.id;
        break;
      }
    }
    return { loop: next, started: false };
  }
  const size = ready.length;
  const first = ready[0];
  if (!first) return { loop, started: false };
  const id = `batch-${first.pr.ref.number}-${ctx.now().getTime().toString(36)}`;
  for (let position = 0; position < size; position++) {
    const cand = ready[position];
    if (!cand?.pr.headSha) continue;
    const batch: MergeBatch = {
      id,
      position,
      size,
      reason: cand.key,
      preHead: cand.pr.headSha,
      headSha: null,
      stackHead: null,
    };
    ctx.store.updateItem(cand.item.id, (i) => ({
      ...i,
      note: pendingBatchNote(size, branch, cand.key),
      mergeBatch: batch,
    }));
  }
  const built = await buildStack(ctx, project, loop, branch, id);
  return { loop: built.loop, started: true };
}

/** Bring the stack's PR branches up to date one on top of the other (bottom first). */
async function buildStack(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  branch: string,
  id: string,
): Promise<{ loop: FactoryLoop; members: BatchItem[]; complete: boolean }> {
  const members = batchMembers(ctx, project, id);
  if (members.length === 0) return { loop, members, complete: false };
  const size = members[0]?.batch.size ?? members.length;
  const reason = members[0]?.batch.reason ?? "";
  let previous: string | null = null;
  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx];
    if (!member) continue;
    if (member.batch.headSha) {
      previous = member.batch.headSha;
      continue;
    }
    if (idx > 0 && !previous) return { loop, members, complete: false };
    const item = ctx.store.item(member.item.id);
    if (!item?.pr || !queued(item, project)) return { loop, members, complete: false };
    const preHead = member.batch.preHead;
    const number = item.pr.number;
    // GitHub makes a new head in the background; give it the CI grace before asking again.
    const asked = item.nudges[`${UPDATE}${preHead}`];
    if (asked && ctx.now().getTime() - Date.parse(asked) < ctx.ciGraceMs) {
      noteIfChanged(ctx, item, pendingBatchNote(size, branch, reason));
      return { loop, members, complete: false };
    }
    const bottom = idx === 0;
    const doing = bottom
      ? `Could not update it with ${branch}`
      : `Could not stack it for the batch against ${branch}`;
    try {
      if (bottom) await ctx.github.updateBranch(project.id, number, preHead);
      else await ctx.github.stackBranch(project.id, number, previous as string, preHead);
    } catch (error) {
      const why = errorMessage(error).replace(/[.\s]+$/, "");
      if (githubRefused(error)) {
        loop = failed(ctx, loop, item, preHead, doing, errorMessage(error), true);
        // This PR and the ones above it leave the batch and re-test on their own.
        stopUnstacked(ctx, members.slice(idx));
        shrinkAfterStop(ctx, project, branch, id);
        return { loop, members: batchMembers(ctx, project, id), complete: false };
      }
      note(ctx, item, `${doing}: ${why}; trying again on the next check`);
      return { loop, members, complete: false };
    }
    const requestedAt = ctx.now().toISOString();
    const current = ctx.store.updateItem(item.id, (i) => ({
      ...i,
      nudges: { ...i.nudges, [`${UPDATE}${preHead}`]: requestedAt },
    }));
    let pr: FactoryPr;
    try {
      pr = await ctx.github.prDetails(project.id, number);
    } catch (error) {
      note(ctx, current, `Could not read the PR: ${errorMessage(error)}`);
      return { loop, members, complete: false };
    }
    const newHead = pr.headSha;
    if (!newHead || newHead === preHead) {
      noteIfChanged(ctx, current, pendingBatchNote(size, branch, reason));
      return { loop, members, complete: false };
    }
    const updated = ctx.store.updateItem(current.id, (i) => {
      const tracked = trackHead(
        i.nudges,
        { headSha: newHead, mergeable: "mergeable" },
        requestedAt,
      ).nudges;
      // The stack only adds other approved PRs to the branch: this PR's own change is the
      // same, so its approval carries to the stacked head without a new review.
      const nudges =
        i.review?.verdict === "approve" ? withVerdictHead(tracked, newHead, requestedAt) : tracked;
      return {
        ...i,
        note: pendingBatchNote(size, branch, reason),
        nudges: { ...nudges, [QUEUE_UPDATED]: requestedAt },
        mergeBatch: i.mergeBatch ? { ...i.mergeBatch, headSha: newHead } : null,
      };
    });
    previous = newHead;
    const at = members.findIndex((m) => m.item.id === updated.id);
    if (at >= 0 && members[at]) {
      members[at] = {
        ...members[at],
        item: updated,
        batch: updated.mergeBatch as MergeBatch,
      };
    }
  }
  const stackHead = members.at(-1)?.batch.headSha ?? null;
  if (!stackHead) return { loop, members, complete: false };
  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx];
    if (!member) continue;
    const item = ctx.store.item(member.item.id);
    if (!item?.mergeBatch) continue;
    if (item.mergeBatch.stackHead === stackHead) {
      noteIfChanged(ctx, item, pendingBatchNote(size, branch, reason));
      continue;
    }
    const updated = ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: pendingBatchNote(size, branch, reason),
      mergeBatch: i.mergeBatch ? { ...i.mergeBatch, stackHead } : null,
    }));
    members[idx] = { ...member, item: updated, batch: updated.mergeBatch as MergeBatch };
  }
  return { loop, members, complete: true };
}

/** Clear a batch from members whose branches were not stacked yet: they re-test individually. */
function stopUnstacked(ctx: FactoryContext, members: BatchItem[]): void {
  const at = ctx.now().toISOString();
  for (const member of members) {
    const item = ctx.store.item(member.item.id);
    if (!item?.mergeBatch || item.stage !== "verifying") continue;
    ctx.store.updateItem(item.id, (i) => ({
      ...i,
      mergeBatch: null,
      note: "Batch stopped; re-testing it on its own",
      nudges: { ...i.nudges, [`${NO_BATCH}${member.batch.preHead}`]: at },
    }));
  }
}

/** After members leave a batch: one left re-tests alone; two or more keep the smaller batch. */
function shrinkAfterStop(ctx: FactoryContext, project: Project, branch: string, id: string): void {
  const remaining = batchMembers(ctx, project, id);
  if (remaining.length === 0) return;
  if (remaining.length === 1) {
    const only = remaining[0];
    if (!only) return;
    ctx.store.updateItem(only.item.id, (i) =>
      i.mergeBatch
        ? {
            ...i,
            mergeBatch: null,
            note: `Re-testing against ${branch}: CI runs on the new head`,
          }
        : i,
    );
    return;
  }
  const size = remaining.length;
  for (const m of remaining) {
    ctx.store.updateItem(m.item.id, (i) =>
      i.mergeBatch ? { ...i, mergeBatch: { ...i.mergeBatch, size } } : i,
    );
  }
}

/** Advance one batch: finish building its stack, gate on the stack head's CI, merge or fall back. */
async function advanceBatch(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  pass: QueuePass,
  branch: string,
  id: string,
  initial: BatchItem[],
): Promise<{ loop: FactoryLoop; hold: boolean }> {
  let members = initial;
  if (members.some((m) => !m.batch.headSha || !m.batch.stackHead)) {
    const built = await buildStack(ctx, project, loop, branch, id);
    loop = built.loop;
    if (!built.complete) return { loop, hold: oneAtATime(ctx, project, loop) };
    members = built.members;
  }
  const size = members[0]?.batch.size ?? members.length;
  const reason = members[0]?.batch.reason ?? "";
  // Validate each member's PR against the stacked head it was given.
  let invalidAt = -1;
  const prs = new Map<string, FactoryPr>();
  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx];
    if (!member) continue;
    const item = ctx.store.item(member.item.id) ?? member.item;
    if (item.stage !== "verifying" || !item.pr || !queued(item, project)) {
      invalidAt = idx;
      break;
    }
    let pr: FactoryPr;
    try {
      pr = await ctx.github.prDetails(project.id, item.pr.number);
    } catch (error) {
      note(ctx, item, `Could not read the PR: ${errorMessage(error)}`);
      return { loop, hold: false };
    }
    if (pr.ref.state === "merged" || pr.ref.state === "closed") {
      const merged = prDecidedOutside(ctx, item, pr.ref);
      loop = merged ? clearFailures(loop) : loop;
      invalidAt = idx;
      break;
    }
    const batch = member.batch;
    if (
      pr.ref.state !== "open" ||
      pr.mergeState === "draft" ||
      !batch.headSha ||
      pr.headSha !== batch.headSha ||
      !approvalCovers(item, batch.headSha) ||
      pr.mergeable === "conflicting"
    ) {
      prs.set(item.id, pr);
      invalidAt = idx;
      break;
    }
    prs.set(item.id, pr);
    members[idx] = { ...member, item, pr };
  }
  if (invalidAt >= 0) {
    loop = await invalidateFrom(ctx, project, loop, branch, members, invalidAt);
    return { loop, hold: false };
  }
  const top = members[members.length - 1];
  if (!top?.batch.stackHead) return { loop, hold: false };
  const topPr = prs.get(top.item.id);
  if (!topPr) return { loop, hold: false };

  // One CI run on the stack head gates the batch.
  const topState = checkState(topPr, top.item);
  if (topState === "pending") {
    for (const m of members) noteIfChanged(ctx, m.item, pendingBatchNote(size, branch, reason));
    return { loop, hold: oneAtATime(ctx, project, loop) };
  }
  if (ctx.settings.get().factory.killSwitch || ctx.projects.get(project.id).killSwitch)
    return { loop, hold: false };
  if (topState === "success") {
    const merged = await mergeMembers(ctx, project, loop, pass, branch, members, members.length);
    return {
      loop: merged.loop,
      hold: merged.stopped && oneAtATime(ctx, project, merged.loop),
    };
  }
  // Red stack head: find the first red PR from the bottom, waiting on a pending lower head.
  let firstRed = members.length - 1;
  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx];
    if (!member) continue;
    const pr = prs.get(member.item.id);
    if (!pr) continue;
    const state = checkState(pr, member.item);
    if (state === "pending") {
      for (const m of members) noteIfChanged(ctx, m.item, pendingBatchNote(size, branch, reason));
      return { loop, hold: oneAtATime(ctx, project, loop) };
    }
    if (state === "failure") {
      firstRed = idx;
      break;
    }
  }
  let stopped = false;
  if (firstRed > 0) {
    const merged = await mergeMembers(ctx, project, loop, pass, branch, members, firstRed);
    loop = merged.loop;
    stopped = merged.stopped;
  }
  if (stopped) return { loop, hold: oneAtATime(ctx, project, loop) };
  // From the first red PR upward: clear the batch, restore the branch to its pre-stack head,
  // and let the normal per-PR re-test rules bring each up to date on its own.
  loop = await fallbackFrom(ctx, project, loop, branch, members.slice(firstRed));
  return { loop, hold: false };
}

/** Merge a prefix of a batch's PRs in stack order, on the batch's green CI result. */
async function mergeMembers(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  pass: QueuePass,
  branch: string,
  members: BatchItem[],
  count: number,
): Promise<{ loop: FactoryLoop; stopped: boolean }> {
  for (let idx = 0; idx < count; idx++) {
    const member = members[idx];
    if (!member) continue;
    // Re-read the item: an earlier member's merge or an outside change can move it.
    const item = ctx.store.item(member.item.id);
    if (item?.stage !== "verifying" || !item.pr) continue;
    const batch = item.mergeBatch ?? member.batch;
    if (!batch.headSha) continue;
    // Pause and the daily merge limit hold the queue (reverts never batch).
    if (loop.state === "paused") {
      note(ctx, item, "Checks passed; waiting while the loop is paused");
      pass.heldAt = item.id;
      return { loop, stopped: true };
    }
    if (!mayMerge(loop.mergesToday, project.factoryLimits)) {
      note(ctx, item, "Checks passed; the daily merge limit is reached");
      pass.heldAt = item.id;
      return { loop, stopped: true };
    }
    if (ctx.settings.get().factory.killSwitch || ctx.projects.get(project.id).killSwitch)
      return { loop, stopped: true };
    let pr: FactoryPr | null = null;
    let tries = 0;
    for (;;) {
      try {
        pr = await ctx.github.prDetails(project.id, item.pr.number);
      } catch (error) {
        note(ctx, item, `Could not read the PR: ${errorMessage(error)}`);
        return { loop, stopped: true };
      }
      if (pr.mergeable === "unknown" && pass.waits > 0 && tries < 3) {
        pass.waits--;
        tries++;
        await ctx.settle();
        continue;
      }
      break;
    }
    if (
      pr?.ref.state !== "open" ||
      pr.mergeState === "draft" ||
      pr.mergeable !== "mergeable" ||
      !pr.headSha ||
      pr.headSha !== batch.headSha ||
      !approvalCovers(item, batch.headSha)
    )
      return { loop, stopped: true };
    if (await ownerHolds(ctx, project, item, pr)) return { loop, stopped: true };
    const result = await autoMerge(ctx, project, loop, item, pr, item.checks, {
      path: "retested",
      note: finalBatchNote(batch, branch),
    });
    if (!("failed" in result)) {
      loop = result;
      continue;
    }
    if (result.settling && pass.waits > 0) {
      pass.waits--;
      await ctx.settle();
      idx--;
      continue;
    }
    const step = afterMerge(ctx, loop, item, batch.headSha, result);
    loop = step.loop;
    return { loop, stopped: true };
  }
  return { loop, stopped: false };
}

/**
 * Invalidate a batch from the first member whose PR changed (push, merge/close, approval
 * lost, conflict): members below keep their stacked result, and from there up each branch is
 * restored to its pre-stack head and marked for an individual re-test.
 */
async function invalidateFrom(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  branch: string,
  members: BatchItem[],
  first: number,
): Promise<FactoryLoop> {
  const reason = members[0]?.batch.reason ?? "";
  const lower = members.slice(0, first).filter((m) => m.batch.headSha !== null);
  const upper = members.slice(first);
  const at = ctx.now().toISOString();
  for (const member of upper) {
    const current = ctx.store.item(member.item.id);
    if (!current?.mergeBatch) continue;
    if (current.stage !== "verifying" || !current.pr) continue;
    const batch = current.mergeBatch;
    const number = current.pr.number;
    let pr: FactoryPr;
    try {
      pr = await ctx.github.prDetails(project.id, number);
    } catch (error) {
      note(ctx, current, `Could not read the PR: ${errorMessage(error)}`);
      return loop;
    }
    if (pr.ref.state === "merged" || pr.ref.state === "closed") {
      const merged = prDecidedOutside(ctx, current, pr.ref);
      loop = merged ? clearFailures(loop) : loop;
      continue;
    }
    const stacked = batch.headSha !== null && batch.headSha !== batch.preHead;
    const stillStacked = stacked && batch.headSha !== null && pr.headSha === batch.headSha;
    if (stillStacked && batch.headSha) {
      try {
        await ctx.github.restoreBranch(project.id, number, batch.preHead, batch.headSha);
      } catch (error) {
        note(
          ctx,
          current,
          `Could not restore it after the batch stopped: ${errorMessage(error)}; trying again on the next check`,
        );
        return loop;
      }
    } else if (stacked && pr.headSha !== batch.headSha) {
      // Its head moved on its own: the usual re-review and approval rules handle it.
      ctx.store.updateItem(current.id, (i) => ({ ...i, mergeBatch: null }));
      continue;
    }
    ctx.store.updateItem(current.id, (i) => {
      const nudges = stillStacked
        ? trackHead(i.nudges, { headSha: batch.preHead, mergeable: "mergeable" }, at).nudges
        : i.nudges;
      const settled =
        stillStacked && i.review?.verdict === "approve"
          ? withVerdictHead(nudges, batch.preHead, at)
          : nudges;
      return {
        ...i,
        mergeBatch: null,
        note: "Batch stopped; re-testing it on its own",
        nudges: { ...settled, [`${NO_BATCH}${batch.preHead}`]: at },
      };
    });
  }
  if (lower.length === 0) return loop;
  if (lower.length === 1) {
    const only = lower[0];
    if (!only) return loop;
    const item = ctx.store.item(only.item.id);
    if (item?.mergeBatch) {
      ctx.store.updateItem(item.id, (i) => ({
        ...i,
        mergeBatch: null,
        note: `Re-testing against ${branch}: CI runs on the new head`,
      }));
    }
    return loop;
  }
  const stackHead = lower[lower.length - 1]?.batch.headSha ?? null;
  if (!stackHead) return loop;
  for (const member of lower) {
    const item = ctx.store.item(member.item.id);
    if (!item?.mergeBatch) continue;
    const batch: MergeBatch = { ...item.mergeBatch, size: lower.length, stackHead };
    ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: pendingBatchNote(lower.length, branch, reason),
      mergeBatch: i.mergeBatch ? batch : null,
    }));
  }
  return loop;
}

/** Clear a batch from the first red PR upward: restore branches, then re-test each alone. */
async function fallbackFrom(
  ctx: FactoryContext,
  project: Project,
  loop: FactoryLoop,
  branch: string,
  members: BatchItem[],
): Promise<FactoryLoop> {
  for (const member of members) {
    let current = ctx.store.item(member.item.id);
    if (current?.stage !== "verifying" || !current.mergeBatch || !current.pr) continue;
    const batch = current.mergeBatch;
    const number = current.pr.number;
    const at = ctx.now().toISOString();
    const stacked = batch.headSha !== null && batch.headSha !== batch.preHead;
    if (stacked && batch.headSha) {
      let pr: FactoryPr;
      try {
        pr = await ctx.github.prDetails(project.id, number);
      } catch (error) {
        note(ctx, current, `Could not read the PR: ${errorMessage(error)}`);
        return loop;
      }
      if (pr.ref.state === "merged" || pr.ref.state === "closed") {
        const merged = prDecidedOutside(ctx, current, pr.ref);
        loop = merged ? clearFailures(loop) : loop;
        continue;
      }
      if (pr.headSha === batch.headSha) {
        try {
          await ctx.github.restoreBranch(project.id, number, batch.preHead, batch.headSha);
        } catch (error) {
          note(
            ctx,
            current,
            `Could not restore it after the red batch: ${errorMessage(error)}; trying again on the next check`,
          );
          return loop;
        }
        let restoredPr: FactoryPr | null = null;
        try {
          restoredPr = await ctx.github.prDetails(project.id, number);
        } catch {
          restoredPr = null;
        }
        current = ctx.store.updateItem(current.id, (i) => {
          const tracked = trackHead(
            i.nudges,
            { headSha: batch.preHead, mergeable: "mergeable" },
            at,
          ).nudges;
          const diff = restoredPr
            ? withSeenDiff(tracked, batch.preHead, restoredPr.diffKey ?? null, at)
            : tracked;
          const settled =
            i.review?.verdict === "approve" ? withVerdictHead(diff, batch.preHead, at) : diff;
          return {
            ...i,
            mergeBatch: null,
            note: "Batch stopped; re-testing it on its own",
            nudges: { ...settled, [`${NO_BATCH}${batch.preHead}`]: at },
          };
        });
      } else {
        // Its head moved on its own: the usual re-review and approval rules handle it.
        ctx.store.updateItem(current.id, (i) => ({ ...i, mergeBatch: null }));
        continue;
      }
    } else {
      ctx.store.updateItem(current.id, (i) => ({
        ...i,
        mergeBatch: null,
        note: "Batch stopped; re-testing it on its own",
        nudges: { ...i.nudges, [`${NO_BATCH}${batch.preHead}`]: at },
      }));
      continue;
    }
    // The normal per-PR re-test: update the restored branch with the default branch, then
    // its own CI run decides when it merges.
    let main: MainSince;
    try {
      main = await ctx.github.mainSince(project.id, number, batch.preHead);
    } catch (error) {
      note(ctx, current, `Could not compare it with ${branch}: ${errorMessage(error)}`);
      continue;
    }
    if (main.behind === 0) continue;
    let restoredPr: FactoryPr;
    try {
      restoredPr = await ctx.github.prDetails(project.id, number);
    } catch (error) {
      note(ctx, current, `Could not read the PR: ${errorMessage(error)}`);
      continue;
    }
    let why: string | null = null;
    if (
      project.factoryLimits.mergePolicy !== "strict" &&
      !current.nudges[`${UPDATE}${batch.preHead}`]
    ) {
      const verdict = fastMergeVerdict({ branch, hold: loop.fastMergeHold, pr: restoredPr, main });
      if (verdict.fast) continue;
      why = verdict.reason;
    }
    const step = await updateWithMain(
      ctx,
      project,
      loop,
      current,
      number,
      batch.preHead,
      main.behind,
      why,
    );
    loop = step.loop;
  }
  return loop;
}
