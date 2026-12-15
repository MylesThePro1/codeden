import {
  type ConflictRecord,
  type DailyControlNeedsAnswer,
  type DailyControlProject,
  type DailyControlStuck,
  type DailyControlSummary,
  type DailyControlWentLive,
  type FactoryDigest,
  type InboxItem,
  inboxWaitsOnYou,
  isFactoryMode,
  isFactorySession,
  type Session,
  sortProjects,
} from "@codeden/contracts";
import { daySpend } from "./factory/context";
import type { DigestNeed } from "./factory/digest";
import { buildDigest, needsYouItems } from "./factory/digest";
import type { FactoryService } from "./factory/factory-service";
import { prInboxIds } from "./factory/merge";
import { localDay } from "./factory/policy";
import { specInboxId } from "./factory/spec-approval";
import type { InboxService } from "./inbox-service";
import type { ConflictService } from "./orchestration/conflicts";
import type { ProjectService } from "./projects/project-service";
import type { SessionRepo } from "./sessions/repo";

/**
 * The Control page's daily summary (#33): one plain-words view across all projects of what
 * went live today, what is stuck and why, and what needs an answer from the owner. Pure
 * aggregation over scripted inputs (a project's factory digest and needs, its open inbox
 * items and conflicts, and its sessions); `dailyControlSummary` below gathers those inputs
 * for every project from the factory, inbox and session state. Per-project factory digests
 * stay as they are: today's shipped list is read from the digest this builds the same way.
 */

/** One project's inputs to the aggregation. */
export interface DailyControlProjectInput {
  projectId: string;
  projectName: string;
  /** Today's factory digest (`buildDigest` output), or null outside the factory modes. */
  digest: FactoryDigest | null;
  /** What waits on a person in the factory (`needsYouItems`): failed, escalated and answering work. */
  needsYou: DigestNeed[];
  /** Why the factory loop is paused, when it is. */
  pausedReason: string | null;
  /** The project's inbox items (open ones count; anything else is ignored). */
  inbox: InboxItem[];
  /** The project's start conflicts (open ones count). */
  conflicts: ConflictRecord[];
  /** The project's sessions. */
  sessions: Session[];
  /** What went wrong for a session, by session id (its failed run's inbox body), when known. */
  sessionErrors?: ReadonlyMap<string, string>;
}

/** The factory loop's paused inbox item (see `pauseLoop` in `factory/context.ts`). */
const pausedInboxId = (projectId: string) => `inbox:factory-paused:${projectId}`;

/** Needs that are stuck work a person has to move, not an answer owed (see `factoryNeed`). */
const STUCK_KINDS: ReadonlySet<DigestNeed["kind"]> = new Set([
  "merge",
  "retry",
  "retry_or_dismiss",
]);

const titleOf = (s: Session): string => s.title?.trim() || s.purpose.trim() || "Session work";

/** Today's summary from scripted project inputs. Pure: no reads, no writes, no clock but `now`. */
export function buildDailyControlSummary(opts: {
  day: string;
  now: Date;
  projects: DailyControlProjectInput[];
}): DailyControlSummary {
  const projects: DailyControlProject[] = [];
  for (const input of opts.projects) {
    const wentLive = wentLiveOf(input, opts.day);
    const needsAnswer = needsAnswerOf(input);
    const stuck = stuckOf(input, new Set(needsAnswer.map((n) => n.inboxItemId)), needsAnswer);
    if (wentLive.length === 0 && stuck.length === 0 && needsAnswer.length === 0) continue;
    projects.push({
      projectId: input.projectId,
      projectName: input.projectName,
      wentLive,
      stuck,
      needsAnswer,
      counts: {
        wentLive: wentLive.length,
        stuck: stuck.length,
        needsAnswer: needsAnswer.length,
      },
    });
  }
  return { day: opts.day, generatedAt: opts.now.toISOString(), projects };
}

/** Merged today: the digest's shipped factory work, then sessions' own merged work, each once. */
function wentLiveOf(input: DailyControlProjectInput, day: string): DailyControlWentLive[] {
  const out: DailyControlWentLive[] = [];
  const factoryPrs = new Set<number>();
  for (const s of input.digest?.shipped ?? []) {
    if (s.pr) factoryPrs.add(s.pr.number);
    out.push({
      source: "factory",
      title: s.title,
      issue: null,
      pr: s.pr,
      sessionId: null,
      factoryItemId: s.itemId,
      reverted: s.reverted,
    });
  }
  const seen = new Set<number>();
  const sessions = input.sessions
    .filter(
      (s) =>
        !isFactorySession(s) &&
        s.status === "completed" &&
        s.pr?.state === "merged" &&
        s.endedAt !== null &&
        localDay(new Date(s.endedAt)) === day,
    )
    .sort((a, b) => String(a.endedAt).localeCompare(String(b.endedAt)));
  for (const s of sessions) {
    const pr = s.pr as NonNullable<Session["pr"]>;
    // The factory already lists this merge as its own shipped work: never twice.
    if (factoryPrs.has(pr.number) || seen.has(pr.number)) continue;
    seen.add(pr.number);
    out.push({
      source: "session",
      title: titleOf(s),
      issue: s.issue,
      pr,
      sessionId: s.id,
      factoryItemId: null,
      reverted: false,
    });
  }
  return out;
}

/**
 * What needs an answer from the owner: exactly the open inbox items `inboxWaitsOnYou` (the
 * inbox's own rule), plus open start conflicts the inbox somehow does not carry. Conflicts
 * are inbox items of kind `conflict` already, so they are normally in the first set by id.
 */
function needsAnswerOf(input: DailyControlProjectInput): DailyControlNeedsAnswer[] {
  const out: DailyControlNeedsAnswer[] = [];
  const seen = new Set<string>();
  for (const item of input.inbox) {
    if (item.status !== "open" || !inboxWaitsOnYou(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({
      inboxItemId: item.id,
      kind: item.kind,
      title: item.title,
      sessionId: item.sessionId,
      issue: item.issue,
      pr: item.pr,
    });
  }
  for (const c of input.conflicts) {
    if (c.status !== "open" || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({
      inboxItemId: c.id,
      kind: "conflict",
      title: `Already running: ${c.request.purpose}`,
      sessionId: c.existing[0]?.sessionId ?? null,
      issue: null,
      pr: null,
    });
  }
  return out;
}

/**
 * Blocked work: factory items a person has to move (failed or escalated, or a PR only a
 * person merges) with what they need, a paused loop's reason, and a person's own sessions
 * that failed or were interrupted with what went wrong. Anything already surfaced as
 * needing an answer (its inbox item waits, or its session is the one being asked) is not
 * repeated here.
 */
function stuckOf(
  input: DailyControlProjectInput,
  needsAnswerIds: ReadonlySet<string>,
  needsAnswer: DailyControlNeedsAnswer[],
): DailyControlStuck[] {
  const out: DailyControlStuck[] = [];
  const openById = new Map(input.inbox.filter((i) => i.status === "open").map((i) => [i.id, i]));
  const askedSessions = new Set(
    needsAnswer.map((n) => n.sessionId).filter((id): id is string => id !== null),
  );
  for (const { item, kind, need } of input.needsYou) {
    if (!STUCK_KINDS.has(kind)) continue;
    const linked = [...prInboxIds(item.id), specInboxId(item.id)];
    if (linked.some((id) => needsAnswerIds.has(id))) continue;
    out.push({
      source: "factory",
      title: item.title,
      reason: `${need}${item.reason ? ` (${item.reason})` : ""}`,
      sessionId: item.builderSessionId,
      factoryItemId: item.id,
      inboxItemId: linked.find((id) => openById.has(id)) ?? null,
      issue: item.issue,
      pr: item.pr,
    });
  }
  if (input.pausedReason && !needsAnswerIds.has(pausedInboxId(input.projectId))) {
    out.push({
      source: "loop",
      title: "Factory loop paused",
      reason: input.pausedReason,
      sessionId: null,
      factoryItemId: null,
      inboxItemId: openById.has(pausedInboxId(input.projectId))
        ? pausedInboxId(input.projectId)
        : null,
      issue: null,
      pr: null,
    });
  }
  for (const s of input.sessions) {
    if (isFactorySession(s) || s.archivedAt) continue;
    if (s.status !== "failed" && s.status !== "interrupted") continue;
    if (askedSessions.has(s.id)) continue;
    const error = firstLine(input.sessionErrors?.get(s.id));
    out.push({
      source: "session",
      title: titleOf(s),
      reason:
        error ??
        (s.status === "failed"
          ? "The session failed before it finished."
          : "The session was interrupted before it finished."),
      sessionId: s.id,
      factoryItemId: null,
      inboxItemId:
        input.inbox.find(
          (i) => i.status === "open" && i.kind === "run_failed" && i.sessionId === s.id,
        )?.id ?? null,
      issue: s.issue,
      pr: s.pr,
    });
  }
  return out;
}

function firstLine(text: string | undefined): string | null {
  const line = text
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return line || null;
}

export interface DailyControlDeps {
  factory: FactoryService;
  projects: ProjectService;
  inbox: InboxService;
  repo: SessionRepo;
  conflicts: ConflictService;
}

/**
 * Gather every project's inputs and aggregate today's summary. Reads only: digests are built
 * the way `writeDigest` builds them (items changed today, what waits on a person, today's
 * spend) but never saved or announced, so per-project digests are untouched.
 */
export function dailyControlSummary(deps: DailyControlDeps): DailyControlSummary {
  const ctx = deps.factory.ctx;
  const now = ctx.now();
  const day = localDay(now);
  const inputs: DailyControlProjectInput[] = sortProjects(deps.projects.list()).map((project) => {
    const inbox = deps.inbox.list({ projectId: project.id });
    const sessions = deps.repo.list({ projectId: project.id });
    const sessionErrors = new Map<string, string>();
    for (const item of inbox) {
      if (
        item.kind === "run_failed" &&
        item.sessionId &&
        item.body &&
        !sessionErrors.has(item.sessionId)
      ) {
        sessionErrors.set(item.sessionId, item.body);
      }
    }
    if (!isFactoryMode(project.autonomyMode)) {
      return {
        projectId: project.id,
        projectName: project.name,
        digest: null,
        needsYou: [],
        pausedReason: null,
        inbox,
        conflicts: deps.conflicts.list({ projectId: project.id }),
        sessions,
        sessionErrors,
      };
    }
    const loop = deps.factory.data.loopOrNew(project.id, now);
    const pausedReason = loop.state === "paused" ? loop.pausedReason : null;
    const needsYou = needsYouItems(ctx, project.id);
    const items = deps.factory.data
      .items(project.id)
      .filter((i) => localDay(new Date(i.updatedAt)) === day);
    const digest = buildDigest({
      projectId: project.id,
      projectName: project.name,
      day,
      items,
      needsYou,
      inbox,
      settled: deps.inbox.list({ projectId: project.id, status: "resolved" }),
      spend: daySpend(ctx, project.id, day, project.factoryLimits),
      limits: project.factoryLimits,
      pausedReason,
      now,
    });
    return {
      projectId: project.id,
      projectName: project.name,
      digest,
      needsYou,
      pausedReason,
      inbox,
      conflicts: deps.conflicts.list({ projectId: project.id }),
      sessions,
      sessionErrors,
    };
  });
  return buildDailyControlSummary({ day, now, projects: inputs });
}
