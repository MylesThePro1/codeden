import type {
  GitHubIssueRef,
  GitHubPrRef,
  GitHubRepo,
  GithubPr,
  RawEventEnvelope,
  Session,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import type { InboxService } from "../inbox-service";
import { type RunnerDeps, runnerErrorCode, runnerForSession } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import type { GithubClient } from "./client";
import { sameRepo } from "./graphql";
import { commentOnIssue } from "./issues";
import type { GithubStore } from "./store";

export interface FollowUpDeps extends RunnerDeps {
  client: GithubClient;
  data: GithubStore;
  repo: SessionRepo;
  inbox: InboxService;
  /** The GitHub coordinates of a project, or null for local projects. */
  repoOf: (projectId: string) => GitHubRepo | null;
  log?: (message: string) => void;
}

/** Statuses where the session did its work and none is in flight, so a merge can close it. */
const SETTLED = new Set(["idle", "interrupted"]);

const refOf = (pr: GithubPr): GitHubPrRef => ({
  number: pr.number,
  url: pr.url,
  state: pr.state,
  title: pr.title,
});

/**
 * The PR a session shows (`session.pr`) after an event for `pr`, when it may have several. The one
 * it shows stays while it is open; then another open one takes over, and with none left, the
 * newest of the two. `others`: its other open PRs, newest first.
 */
function sessionPr(shown: GitHubPrRef | null, pr: GithubPr, others: GithubPr[]): GitHubPrRef {
  const kept = shown && shown.number !== pr.number ? shown : null;
  if (kept && others.some((o) => o.number === kept.number)) return kept;
  if (isOpen(pr)) return refOf(pr);
  if (others[0]) return refOf(others[0]);
  return kept && kept.number > pr.number ? kept : refOf(pr);
}

const isOpen = (pr: GithubPr) => pr.state === "open" || pr.state === "draft";

/**
 * The merged PR that ends the session's work, once none of its PRs (`all`) is open: the last one
 * merged. A session on an issue may open side PRs, so there only one from its own branch or one
 * that names the issue counts. Null when there is none, or when it had merged before `pr`, the one
 * just merged or closed, was even opened: the work was over then already.
 */
function endingPr(session: Session, all: GithubPr[], pr: GithubPr): GithubPr | null {
  if (all.some(isOpen)) return null;
  const { issue } = session;
  const [last] = all
    .filter((p) => p.state === "merged")
    .filter((p) => !issue || p.headBranch === session.branch || names(p, issue))
    .sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? "") || b.number - a.number);
  if (!last || last.number === pr.number) return last ?? null;
  return (pr.createdAt ?? "") <= (last.mergedAt ?? "") ? last : null;
}

/** The PR says it closes this issue, which is in its own repository. */
const names = (pr: GithubPr, issue: GitHubIssueRef) =>
  pr.linkedIssues.includes(issue.number) && sameRepo(issue.url, pr.url);

/**
 * Keeps sessions in step with their PRs (§9): every `pr.*` event updates the session's PR link,
 * a merge comments on the issues the PR names, and once none of the session's PRs is open, the one
 * that ends its work (`endingPr`) marks it done (stopping its idle provider process) and comments
 * on its issue. Runs after commit, never inside the store's notification.
 */
export class PrFollowUp {
  /** Sessions' issues commented on, with the PR that resolved them: PRs may merge together. */
  private readonly resolved = new Set<string>();

  constructor(private readonly deps: FollowUpDeps) {}

  onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.type.startsWith("pr.")) continue;
      const { pr } = e.payload as { pr: GithubPr };
      if (!pr.sessionId) continue;
      setImmediate(() => {
        this.handle(e.type, pr).catch((error: unknown) =>
          this.deps.log?.(`github follow-up for PR #${pr.number}: ${errorMessage(error)}`),
        );
      });
    }
  }

  /** Exposed for tests: apply one PR event to its session. */
  async handle(type: string, pr: GithubPr): Promise<void> {
    const sessionId = pr.sessionId;
    const found = sessionId ? this.deps.repo.find(sessionId) : undefined;
    if (!found) return;
    const all = this.deps.data.prsOf(pr.projectId, found.session.id);
    const others = all.filter((p) => isOpen(p) && p.number !== pr.number);
    const relink = (s: Session): Session => {
      const ref = sessionPr(s.pr, pr, others);
      const same =
        s.pr?.number === ref.number && s.pr.state === ref.state && s.pr.title === ref.title;
      return same ? s : { ...s, pr: ref };
    };
    if (type !== "pr.merged" && type !== "pr.closed") {
      this.deps.repo.update(found.session.id, relink);
      return;
    }
    const session = found.session;
    const ending = endingPr(session, all, pr);
    const closeIt =
      ending !== null &&
      SETTLED.has(session.status) &&
      !this.deps.data.hasQueuedMessages(session.id);
    if (closeIt) await this.stopProcess(session.id);
    const updated = this.deps.repo.update(session.id, (s) => {
      // The provider exit we just caused may already have marked it `stopped`; merged wins.
      if (closeIt && s.status !== "failed" && s.status !== "completed") {
        return { ...relink(s), status: "completed", endedAt: new Date().toISOString() };
      }
      return relink(s);
    });
    if (closeIt) {
      // The session ends completed: its requests expire cancelled with it (#29).
      this.deps.repo.cancelOpenRequests(session.id, true);
      this.deps.inbox.dismissRequestsForSession(session.id, "pull request merged");
    }
    await this.linkBack(updated, pr, ending);
  }

  private async stopProcess(sessionId: string): Promise<void> {
    try {
      await runnerForSession(this.deps, sessionId).request(
        { name: "session.stop", sessionId },
        15_000,
      );
    } catch (error) {
      const code = runnerErrorCode(error);
      if (code !== "unknown_session" && code !== "runner_unavailable") {
        this.deps.log?.(`github follow-up: stopping ${sessionId}: ${errorMessage(error)}`);
      }
    }
  }

  /**
   * Comment that a merged PR resolved an issue: on each one `pr` names when it merged, and on the
   * session's own once, by the PR that ended its work (`ending`).
   */
  private async linkBack(session: Session, pr: GithubPr, ending: GithubPr | null): Promise<void> {
    const repo = this.deps.repoOf(pr.projectId);
    if (!repo) return;
    const own = session.issue && sameRepo(session.issue.url, pr.url) ? session.issue.number : null;
    const resolved = pr.state === "merged" ? pr.linkedIssues.filter((n) => n !== own) : [];
    const comments = resolved.map((number) => ({ number, by: pr }));
    const key = `${session.id}:${ending?.number}`;
    if (own !== null && ending && !this.resolved.has(key)) {
      this.resolved.add(key);
      comments.push({ number: own, by: ending });
    }
    const label = session.title ? `${session.title} (\`${session.id}\`)` : `\`${session.id}\``;
    for (const { number, by } of comments) {
      await commentOnIssue(
        { client: this.deps.client },
        repo,
        number,
        `Resolved by #${by.number}, merged${by.mergedAt ? ` at ${by.mergedAt}` : ""}.\n\n<sub>CodeDen session ${label}</sub>`,
      );
    }
  }
}
