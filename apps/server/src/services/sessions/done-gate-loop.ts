import {
  agentEventToNewEvent,
  CHECK_RUN_NOTICE,
  CheckRunData,
  DONE_GATE_MAX_ROUNDS,
  DONE_GATE_NOTICE,
  DoneGateData,
  doneGateCardMessage,
  doneGateItemId,
  doneGateMessage,
  type GitHubPrRef,
  type GithubIssue,
  type GithubPr,
  type InboxItem,
  type Item,
  type ItemOf,
  type Project,
  type RawEventEnvelope,
  type Session,
  type SessionResult,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { namedPaths } from "../factory/item-paths";
import type { RunnerPort } from "../runner-port";
import { statsFromPatch } from "../workbench/diff-files";
import { type DoneGateEvidence, doneGateApplies, missingDoneGateEvidence } from "./done-gate";
import type { SessionRepo } from "./repo";
import { sessionWorkdir } from "./workdir";

/** A pull request as the gate reads it: the stored row or the `pr.opened` event's own. */
export interface GatePr {
  number: number;
  state: string;
  baseBranch?: string;
  headSha?: string | null;
}

export interface DoneGateLoopDeps {
  store: EventStore;
  repo: SessionRepo;
  /** The session's project, for its folder (`doneGate` lives in the project's own config). */
  project: (projectId: string) => Project | undefined;
  /** The linked issue, for the paths it names. */
  issue: (projectId: string, number: number) => GithubIssue | undefined;
  /** The stored pull request of the session, for its head commit and state. */
  pr: (projectId: string, number: number) => GithubPr | undefined;
  /** The runner that hosts the session, for the branch's diff. */
  runnerOf: (sessionId: string) => RunnerPort;
  /** Send CodeDen's message to an idle session, starting a turn. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  log?: (message: string) => void;
}

/** A gate verdict card already in the transcript, with its parsed data. */
interface GateCard {
  item: ItemOf<"notice">;
  data: DoneGateData;
}

/**
 * The server-side done gate (#577, #578). An eligible agent session's done claim is verified
 * against evidence: an open pull request, a branch diff that is not empty and touches a path the
 * issue names when it names any, and test evidence (what `finish` reported, or a green project
 * check run). Two things invoke it:
 * - `finish` (the tool's `done` claim): a claim that is missing something is not recorded, and
 *   the tool answers with exactly what is missing and what to do next.
 * - `pr.opened` (and `pr.updated` when the head commit changed): the gate runs while the turn
 *   goes on, records its verdict as a notice card in the turn, and sends a failed verdict back
 *   as a `codeden` message.
 * After `DONE_GATE_MAX_ROUNDS` failed rounds the gate stops sending the session back and raises
 * an inbox item instead. Verdicts live in the transcript's cards: a head commit with a `passed`
 * or `cap_reached` card is never gated again, and a session with a `cap_reached` card is done.
 */
export class DoneGateLoop {
  /** One verdict per session at a time: a later trigger runs after the one in flight. */
  private readonly queues = new Map<string, Promise<void>>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: DoneGateLoopDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
  }

  /** Run `task` after whatever gate work the session already has, so verdicts never interleave. */
  private serialize<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(sessionId, tail);
    void tail.then(() => {
      if (this.queues.get(sessionId) === tail) this.queues.delete(sessionId);
    });
    return run;
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "pr.opened" && e.type !== "pr.updated") continue;
      const payload = e.payload as { pr?: GithubPr; changes?: string[] };
      const pr = payload.pr;
      if (!pr?.sessionId || pr.state !== "open") continue;
      // A new head commit, or a draft marked ready: the session's work is up for the gate now.
      const changed = payload.changes ?? [];
      if (e.type === "pr.updated" && !changed.includes("headSha") && !changed.includes("state")) {
        continue;
      }
      setImmediate(() => void this.gatePr(pr));
    }
  }

  /** The `pr.opened` trigger (#578): gate the eligible session, record the verdict, send it back. */
  private gatePr(pr: GithubPr): Promise<void> {
    const sessionId = pr.sessionId;
    if (this.stopped || !sessionId) return Promise.resolve();
    return this.serialize(sessionId, () => this.runPr(pr, sessionId)).catch((error: unknown) => {
      this.deps.log?.(`done gate for ${sessionId}: ${errorMessage(error)}`);
    });
  }

  private async runPr(pr: GithubPr, sessionId: string): Promise<void> {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return;
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    if (!doneGateApplies(session, project?.path)) return;
    const cards = this.cards(session);
    // The gate is done with this session once it hit its cap, and with a commit it already
    // passed or failed: no verdict is recorded twice for the same head.
    if (cards.some((c) => c.data.outcome === "cap_reached")) return;
    const head = pr.headSha;
    if (
      head &&
      cards.some(
        (c) =>
          c.data.headSha === head && (c.data.outcome === "passed" || c.data.outcome === "failed"),
      )
    ) {
      return;
    }
    const evidence = await this.evidence(session, { pr });
    if (!evidence) return;
    const missing = missingDoneGateEvidence(evidence);
    const failed = this.failedRounds(cards);
    if (missing.length === 0) {
      this.card(session, {
        outcome: "passed",
        headSha: head ?? null,
        round: failed,
        maxRounds: DONE_GATE_MAX_ROUNDS,
        missing: [],
      });
      return;
    }
    const round = failed + 1;
    const data: DoneGateData = {
      outcome: round >= DONE_GATE_MAX_ROUNDS ? "cap_reached" : "failed",
      headSha: head ?? null,
      round,
      maxRounds: DONE_GATE_MAX_ROUNDS,
      missing,
    };
    this.card(session, data);
    if (data.outcome === "cap_reached") {
      this.escalate(
        session,
        { number: pr.number, url: pr.url, state: pr.state, title: pr.title },
        data,
      );
    } else {
      await this.sendBack(session.id, data);
    }
  }

  /**
   * The `finish` tool's done claim (#577). Returns null when the claim stands (or the gate does
   * not apply); otherwise records the verdict and returns what CodeDen tells the agent.
   */
  finish(
    sessionId: string,
    result: Pick<SessionResult, "outcome" | "tests">,
  ): Promise<string | null> {
    if (this.stopped) return Promise.resolve(null);
    // A session saying it could not do the work is not claiming it is done.
    if (result.outcome === "blocked" || result.outcome === "failed") return Promise.resolve(null);
    // Waits for a gate already judging this session, so neither verdict bypasses the other.
    return this.serialize(sessionId, () => this.runFinish(sessionId, result)).catch(
      (error: unknown) => {
        this.deps.log?.(`done gate for ${sessionId}: ${errorMessage(error)}`);
        return null;
      },
    );
  }

  private async runFinish(
    sessionId: string,
    result: Pick<SessionResult, "outcome" | "tests">,
  ): Promise<string | null> {
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return null;
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    if (!doneGateApplies(session, project?.path)) return null;
    const stored =
      session.projectId && session.pr
        ? this.deps.pr(session.projectId, session.pr.number)
        : undefined;
    const evidence = await this.evidence(session, {
      pr: stored ?? session.pr,
      tests: result.tests,
    });
    if (!evidence) return null;
    const missing = missingDoneGateEvidence(evidence);
    const cards = this.cards(session);
    const headSha = stored?.headSha ?? null;
    if (missing.length === 0) {
      this.card(session, {
        outcome: "passed",
        headSha,
        round: this.failedRounds(cards),
        maxRounds: DONE_GATE_MAX_ROUNDS,
        missing: [],
      });
      return null;
    }
    // Already capped: the session is told no more, and no further card or inbox item is made.
    const capped = cards.find((c) => c.data.outcome === "cap_reached");
    if (capped) return doneGateMessage(capped.data);
    const round = this.failedRounds(cards) + 1;
    const data: DoneGateData = {
      outcome: round >= DONE_GATE_MAX_ROUNDS ? "cap_reached" : "failed",
      headSha,
      round,
      maxRounds: DONE_GATE_MAX_ROUNDS,
      missing,
    };
    this.card(session, data);
    if (data.outcome === "cap_reached") this.escalate(session, session.pr ?? null, data);
    return doneGateMessage(data);
  }

  /** The session's evidence; null when the branch diff cannot be read (the gate abstains). */
  private async evidence(
    session: Session,
    opts: { pr: GatePr | null; tests?: string },
  ): Promise<DoneGateEvidence | null> {
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    const base = opts.pr?.baseBranch ?? session.baseBranch ?? project?.defaultBranch ?? null;
    const changedPaths = base ? await this.branchPaths(session, base) : null;
    if (changedPaths === null) return null;
    return {
      pr: opts.pr ? { state: opts.pr.state } : null,
      changedPaths,
      issuePaths: this.issuePaths(session),
      tests: opts.tests?.trim() ? opts.tests : this.testEvidence(session),
    };
  }

  /**
   * Paths the session's branch changes since it left `base`: the diff from the branch's merge
   * base with the base branch to `HEAD`, so files that only moved on the base branch
   * afterwards are not counted. Null when no comparison could be made.
   */
  private async branchPaths(session: Session, base: string): Promise<string[] | null> {
    let cwd: string;
    try {
      cwd = sessionWorkdir(session);
    } catch {
      return null;
    }
    const runner = this.deps.runnerOf(session.id);
    const refs =
      base.startsWith("origin/") || base.startsWith("refs/") ? [base] : [base, `origin/${base}`];
    for (const fromRef of refs) {
      try {
        const fork = await runner.request(
          { name: "git.mergeBase", cwd, a: fromRef, b: "HEAD" },
          60_000,
        );
        if (!fork.sha) continue;
        const res = await runner.request(
          { name: "git.diff", cwd, fromRef: fork.sha, toRef: "HEAD" },
          60_000,
        );
        return (res.files ?? statsFromPatch(res.diff)).map((f) => f.path);
      } catch (error) {
        this.deps.log?.(
          `done gate for ${session.id}: diff against ${fromRef}: ${errorMessage(error)}`,
        );
      }
    }
    this.deps.log?.(`done gate for ${session.id}: no ${base} branch to compare the work with`);
    return null;
  }

  /** Paths the linked issue names. */
  private issuePaths(session: Session): string[] {
    if (!session.projectId || !session.issue) return [];
    const issue = this.deps.issue(session.projectId, session.issue.number);
    if (!issue) return [];
    return namedPaths([issue.title, issue.body ?? ""].join("\n"));
  }

  /** The test evidence on record: what the last finish reported, or a green check run. */
  private testEvidence(session: Session): string | null {
    const reported = session.result?.tests?.trim();
    if (reported) return reported;
    const notices = this.deps.repo.rootItems(session, ["notice"]);
    for (let i = notices.length - 1; i >= 0; i--) {
      const item = notices[i];
      if (item?.kind !== "notice" || item.code !== CHECK_RUN_NOTICE) continue;
      const parsed = CheckRunData.safeParse(item.data);
      return parsed.success && parsed.data.outcome === "passed" ? "project checks passed" : null;
    }
    return null;
  }

  /** The gate's verdict cards already in the session's transcript. */
  private cards(session: Session): GateCard[] {
    const out: GateCard[] = [];
    for (const item of this.deps.repo.rootItems(session, ["notice"])) {
      if (item.kind !== "notice" || item.code !== DONE_GATE_NOTICE) continue;
      const parsed = DoneGateData.safeParse(item.data);
      if (parsed.success) out.push({ item, data: parsed.data });
    }
    return out;
  }

  private failedRounds(cards: readonly GateCard[]): number {
    return cards.filter((c) => c.data.outcome !== "passed").length;
  }

  /** Write the verdict card into the session's latest root turn. */
  private card(session: Session, data: DoneGateData): void {
    if (this.stopped || !session.rootThreadId) return;
    const turnId = this.deps.repo.rootTurnIds(session).at(-1);
    if (!turnId) return;
    const item: Item = {
      id: doneGateItemId(data),
      kind: "notice",
      status: "completed",
      level: data.outcome === "passed" ? "info" : "warning",
      code: DONE_GATE_NOTICE,
      message: doneGateCardMessage(data),
      data,
    };
    try {
      this.deps.store.append([
        agentEventToNewEvent(session.id, {
          type: "item.completed",
          threadId: session.rootThreadId,
          turnId,
          item,
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`done gate for ${session.id}: card: ${errorMessage(error)}`);
    }
  }

  private async sendBack(sessionId: string, data: DoneGateData): Promise<void> {
    try {
      await this.deps.send(sessionId, {
        text: doneGateMessage(data),
        attachments: [],
        from: "codeden",
      });
    } catch (error) {
      this.deps.log?.(`done gate for ${sessionId}: send: ${errorMessage(error)}`);
    }
  }

  /** Cap reached: one inbox item for the person, instead of another round. */
  private escalate(session: Session, pr: GitHubPrRef | null, data: DoneGateData): void {
    const now = new Date().toISOString();
    const item: InboxItem = {
      id: `inbox:done-gate:${session.id}:${pr?.number ?? 0}:${data.headSha?.slice(0, 12) ?? "none"}`,
      kind: "message",
      status: "open",
      priority: "high",
      notify: "failure",
      title: `Done gate failed after ${data.round} rounds: ${session.title ?? "session"}`,
      body: `The session's done claim is still missing: ${data.missing.join("; ")}. The gate has stopped sending it back.`,
      projectId: session.projectId,
      sessionId: session.id,
      threadId: null,
      itemId: null,
      requestId: null,
      issue: session.issue,
      pr: pr ? { number: pr.number, url: pr.url, state: pr.state, title: pr.title } : null,
      automationRunId: null,
      createdAt: now,
      updatedAt: now,
      resolvedAt: null,
      resolution: null,
    };
    this.deps.store.append([{ type: "inbox.created", sessionId: null, payload: { item } }]);
  }
}
