import {
  type IssueTracker,
  noTrackerCapabilities,
  type TrackerAuthor,
  type TrackerCapabilities,
  type TrackerIssue,
  type TrackerIssueDetails,
  type TrackerIssueRef,
  type TrackerIssueStatus,
} from "@codeden/contracts";
import type { GithubService } from "../github/github-service";
import { authorAssociation, closingIssueNumbers } from "../github/graphql";
import { commenters } from "../github/issue-reads";

/**
 * The `IssueTracker` adapter over GitHub Issues (#180, mirroring upstream #720): every call
 * reuses `GithubService` and its one Octokit client, so behaviour is exactly today's.
 */
export class GithubIssueTracker implements IssueTracker {
  constructor(
    private readonly github: GithubService,
    readonly projectId: string,
  ) {}

  capabilities(): TrackerCapabilities {
    // GitHub Issues as this adapter uses them. Hierarchy (sub-issues), phases, dependencies,
    // checklists and priority exist on GitHub in some form, but nothing here reads or writes
    // them yet, so the flags stay off until an adapter implements them.
    return {
      ...noTrackerCapabilities(),
      labels: true,
      comments: true,
      stateReasons: true,
      authorAssociation: true,
      nativePrLinking: true,
    };
  }

  async viewerLogin(): Promise<string | null> {
    return this.github
      .connection()
      .then((c) => c.login)
      .catch(() => null);
  }

  async issueAuthor(number: number): Promise<TrackerAuthor> {
    const repo = this.github.githubRepo(this.projectId);
    const data = await this.github.client.run(
      async (o) =>
        (await o.rest.issues.get({ owner: repo.owner, repo: repo.repo, issue_number: number }))
          .data,
    );
    return {
      login: data.user?.login ?? null,
      association: authorAssociation(data.author_association),
    };
  }

  commenters(number: number, opts: { pr: boolean }): Promise<TrackerAuthor[]> {
    return commenters(this.github, this.projectId, number, opts.pr);
  }

  async listIssues(
    opts: { state?: "open" | "closed" | "all"; labels?: string[]; limit?: number } = {},
  ): Promise<TrackerIssue[]> {
    const issues = await this.github.listIssues(this.projectId, opts);
    return issues.map(toTrackerIssue);
  }

  async getIssue(number: number): Promise<TrackerIssueDetails> {
    const issue = await this.github.getIssue(this.projectId, number);
    return {
      ...toTrackerIssue(issue),
      recentComments: issue.recentComments.map((c) => ({
        id: c.id,
        author: c.author,
        body: c.body,
        createdAt: c.createdAt,
        url: c.url,
      })),
    };
  }

  async createIssue(req: {
    title: string;
    body: string;
    labels: string[];
  }): Promise<TrackerIssueRef> {
    const issue = await this.github.createIssue(this.projectId, req);
    return { key: keyOf(issue.number), number: issue.number, url: issue.url, title: issue.title };
  }

  async comment(number: number, body: string): Promise<{ id: string; url: string }> {
    const comment = await this.github.commentOnIssue(this.projectId, number, body);
    return { id: String(comment.id), url: comment.url };
  }

  async setLabels(number: number, change: { add: string[]; remove: string[] }): Promise<void> {
    await this.github.labelIssue(this.projectId, number, change);
  }

  async setStatus(number: number, status: TrackerIssueStatus): Promise<void> {
    const repo = this.github.githubRepo(this.projectId);
    await this.github.client.run(async (o) => {
      await o.rest.issues.update({
        owner: repo.owner,
        repo: repo.repo,
        issue_number: number,
        state: status === "started" ? "open" : "closed",
        ...(status === "started"
          ? {}
          : { state_reason: status === "completed" ? "completed" : "not_planned" }),
      });
    });
    // The projection follows on the next poll, as after every issue write.
    this.github.sync.soon(this.projectId);
  }

  issueUrl(ref: Pick<TrackerIssueRef, "url">): string {
    return ref.url;
  }

  closingKeywordFor(number: number): string {
    return `Fixes ${keyOf(number)}`;
  }

  parseClosingRefs(body: string): number[] {
    return closingIssueNumbers(body);
  }
}

/** GitHub's key for an issue: `#12`. */
function keyOf(number: number): string {
  return `#${number}`;
}

/** The GitHub projection as the tracker-neutral issue shape. */
function toTrackerIssue(issue: {
  projectId: string;
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
  labels: string[];
  author: string | null;
  body: string | null;
  comments: number;
  createdAt: string | null;
  updatedAt: string;
  closedAt: string | null;
  stateReason?: "completed" | "not_planned" | "duplicate" | null;
  sessionIds: string[];
}): TrackerIssue {
  return {
    projectId: issue.projectId,
    tracker: "github",
    // GitHub's database id isn't in the projection; the key (`#12`) identifies it here.
    externalId: null,
    key: keyOf(issue.number),
    number: issue.number,
    title: issue.title,
    state: issue.state,
    url: issue.url,
    labels: issue.labels,
    author: issue.author,
    body: issue.body,
    comments: issue.comments,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    closedAt: issue.closedAt,
    stateReason: issue.stateReason ?? null,
    sessionIds: issue.sessionIds,
  };
}
