import {
  type ChecksState,
  type GitHubIssueRef,
  type GitHubPrRef,
  type GithubAuthorAssociation,
  type GithubIssue,
  type GithubLabelApplication,
  type GithubPrDetails,
  githubPrId,
  type IssueTracker,
  type Mergeable,
  type PrMergeState,
} from "@codeden/contracts";
import { conflict, errorMessage } from "../errors";
import { GithubRateLimitError } from "../github/client";
import { EVIDENCE_HEADING } from "../github/evidence";
import type { GithubService } from "../github/github-service";
import { labelApplications } from "../github/issue-reads";
import type { TrackerRegistry } from "../tracker/tracker-registry";
import { type CiExpectation, ciExpectation, type PolicyReads } from "./ci-policy";
import * as commentOps from "./github-port-comments";
import * as prOps from "./github-port-prs";
import * as revertOps from "./github-port-revert";
import { emptyRollups } from "./github-port-watch";

/** A pull request as the merge checks read it. */
export interface FactoryPr {
  ref: GitHubPrRef;
  title: string;
  body: string;
  headSha: string | null;
  headBranch: string;
  baseBranch?: string;
  reportedChecks?: number;
  /** Combined state of CI on the head commit. */
  checks: ChecksState;
  failedChecks: string[];
  /**
   * Whether it merges cleanly into its base. GitHub runs no `pull_request` workflows while it
   * is `conflicting`, so no CI reports until the author resolves the conflicts.
   */
  mergeable: Mergeable;
  /**
   * GitHub's detailed merge state (`PrMergeState`): `behind` means branch protection requires
   * the PR to be up to date before it merges. Absent: unknown.
   */
  mergeState?: PrMergeState;
  additions: number;
  deletions: number;
  files: string[];
  /**
   * How many files GitHub counts as changed; more than `files.length` past its 3000-file list.
   * Absent: `files` is the whole list.
   */
  changedFiles?: number;
  /** The paths renamed files had before the PR (they count as changed for the merge queue). */
  renamedFrom?: string[];
  /**
   * Added + deleted lines per file, when GitHub reports them; `previousPath` is a renamed or
   * copied file's old path.
   */
  fileLines?: Array<{ path: string; previousPath?: string; lines: number }>;
  /**
   * Fingerprint of what the PR at `headSha` itself changes (`prDiffKey`, read pinned to that
   * commit): the same on a head that only brought the default branch in, so the approval
   * carries over (`approval.ts`). Null when it can't be told; absent when not read.
   */
  diffKey?: string | null;
}

/** What the default branch has that a PR's head doesn't (`FactoryGithub.mainSince`). */
export interface MainSince {
  /** Commits on the default branch since the PR's merge base (0: up to date). */
  behind: number;
  /** Files those commits changed (old paths of renames included). */
  files: string[];
  /** False when GitHub's list stops short (it lists at most 300 files), so `files` may miss some. */
  complete: boolean;
}

/** Commit-level CI state, for watching main after a merge. */
export type CommitChecks = ChecksState;

/** A commit on the default branch and its CI. */
export interface MainHead {
  sha: string;
  checks: CommitChecks;
  /** Names of the checks that failed on it. */
  failed: string[];
}

/** Evidence attached to a PR (or its issue) through `attach_evidence`. */
export interface PrEvidence {
  /** Screenshots or other images. */
  screenshots: boolean;
  /** Raw test output (`attach_evidence` with `testOutput`). */
  testOutput: boolean;
}

/**
 * The newest owner comment on an item's issue or pull request, and when the head commit was
 * made: a comment newer than the head is a person's word the merge waits for.
 */
export interface OwnerCommentRead {
  /** The newest conversation comment by a repository owner that CodeDen didn't post. */
  comment: commentOps.OwnerComment | null;
  /** When the head commit was made; null when GitHub didn't say. */
  headAt: string | null;
}

/** Who opened an issue, fresh from GitHub. */
export interface IssueAuthor {
  login: string | null;
  /** Their relation to the repository (`owner`, `member` and `collaborator` have write access). */
  association: GithubAuthorAssociation;
}

/** Who wrote a comment or a review on an issue or pull request, fresh from GitHub. */
export type Commenter = IssueAuthor;

/**
 * What the factory needs from GitHub (§9), as a port so tests can run the loop against a
 * scripted GitHub. `GithubFactoryPort` implements it over `GithubService`.
 */
export interface FactoryGithub {
  /** Whether the project has what a factory works through: a GitHub repository, or git alone. */
  canRun(projectId: string): boolean;
  /** What on this computer keeps a factory from running on the project; null when nothing does. */
  blockedBy?(projectId: string): string | null;
  /**
   * The login of the account CodeDen uses on GitHub (always trusted); null when unknown. In a
   * project whose work is kept here, the person (`LOCAL_WORK_AUTHOR`).
   */
  viewerLogin(projectId?: string): Promise<string | null>;
  /** An issue's author and their association with the repository (one API call). */
  issueAuthor(projectId: string, number: number): Promise<IssueAuthor>;
  /**
   * Everyone who commented on an issue or pull request, one entry per comment: its conversation
   * and, with `pr`, the pull request's reviews and review comments.
   */
  commenters(projectId: string, number: number, opts: { pr: boolean }): Promise<Commenter[]>;
  createIssue(
    projectId: string,
    req: { title: string; body: string; labels: string[] },
  ): Promise<GitHubIssueRef>;
  labelIssue(projectId: string, number: number, labels: string[]): Promise<void>;
  /** Remove labels from an issue (one it doesn't have is no error); the projection follows. */
  unlabelIssue(projectId: string, number: number, labels: string[]): Promise<void>;
  comment(projectId: string, number: number, body: string): Promise<void>;
  /**
   * Who applied or removed each label on an issue, in order, with how they relate to the
   * repository (the factory's label trust, `label-trust.ts`): labels are stranger-suppliable
   * input, so only a trusted applier's label may steer routing or a split.
   */
  labelApplications(projectId: string, number: number): Promise<GithubLabelApplication[]>;
  /** Close an issue as completed (a split parent whose children all merged, or work already done). */
  closeIssue(projectId: string, number: number): Promise<void>;
  /** Open issues (projection), for intake. */
  openIssues(projectId: string): GithubIssue[];
  /** One issue from the projection (open or closed); null when it was never synced. */
  issue(projectId: string, number: number): GithubIssue | null;
  /** Numbers of the issues closed as completed, in one read. */
  completedIssues(projectId: string): Set<number>;
  /** A PR as last synced (projection, no API call); null when unknown. */
  prRef(projectId: string, number: number): GitHubPrRef | null;
  /**
   * A merged PR that closes the issue (it links it with "Fixes #n"), from the projection; null
   * when none is known.
   */
  mergedPrClosing(projectId: string, issueNumber: number): GitHubPrRef | null;
  /** The PR a session opened (or whose head is its branch), if known. */
  prForSession(projectId: string, sessionId: string, branch: string | null): GitHubPrRef | null;
  ciExpectation(projectId: string, pr: FactoryPr, reads?: PolicyReads): Promise<CiExpectation>;
  prDetails(projectId: string, number: number): Promise<FactoryPr>;
  /** Read-only hints for the verification pass. The merge queue always reads afresh. */
  verificationReads?(
    projectId: string,
    numbers: number[],
  ): Promise<Map<number, () => Promise<FactoryPr>>>;
  /** Merged commits confirmed to have no checks, queried together. */
  emptyRollups?(projectId: string, shas: string[]): Promise<Set<string>>;
  /** Screenshots and test output attached to the PR (or its issue) with `attach_evidence`. */
  evidence(projectId: string, prNumber: number, issueNumber: number | null): Promise<PrEvidence>;
  /**
   * The newest owner comment on the PR or its issue (CodeDen's own excluded), and the head
   * commit's date: the merge waits when the comment is newer (`owner_comment` check).
   */
  ownerComment(
    projectId: string,
    prNumber: number,
    issueNumber: number | null,
    headSha: string | null,
  ): Promise<OwnerCommentRead>;
  merge(
    projectId: string,
    number: number,
    opts: { sha: string | null; title: string },
  ): Promise<{ merged: boolean; sha: string | null }>;
  commitChecks(projectId: string, sha: string): Promise<CommitChecks>;
  /** Names of the checks that failed on a commit (CI on the default branch after a merge). */
  failedChecks(projectId: string, sha: string): Promise<string[]>;
  /** Head of the default branch and its CI state. */
  mainHead(projectId: string): Promise<MainHead>;
  /**
   * The default branch's head as it was at `at` (its newest commit then) and that commit's CI
   * now; null when the branch had no commit by then.
   */
  mainHeadAt(projectId: string, at: string): Promise<MainHead | null>;
  /** Commits the default branch has that the PR's head (`headSha`) doesn't; 0 when up to date. */
  behindBy(projectId: string, number: number, headSha: string): Promise<number>;
  /**
   * The commits the default branch has that the PR's head doesn't, and the files they changed
   * (one compare from the merge base), for the merge queue's fast path.
   */
  mainSince(projectId: string, number: number, headSha: string): Promise<MainSince>;
  /**
   * Bring a PR up to date with the default branch on GitHub (`update-branch`, no agent). Throws
   * when the head is no longer `expectedHeadSha` or the merge would conflict.
   */
  updateBranch(projectId: string, number: number, expectedHeadSha: string): Promise<void>;
  /**
   * Stack a PR's branch on another stacked head (a batched merge-queue re-test): merge
   * `headSha` (the previous PR's stacked head) into the PR's branch, pinned to
   * `expectedHeadSha` (`repos.merge`). Throws when the head moved or the merge conflicts.
   */
  stackBranch(
    projectId: string,
    number: number,
    headSha: string,
    expectedHeadSha: string,
  ): Promise<void>;
  /**
   * Put a PR's branch back to its head before the factory stacked it (`headSha`), pinned to
   * the stacked head (`expectedHeadSha`): undoes only the factory's stack commit, for a batch
   * that fell back to a per-PR re-test.
   */
  restoreBranch(
    projectId: string,
    number: number,
    headSha: string,
    expectedHeadSha: string,
  ): Promise<void>;
  /** Comment on a pull request, then close it (a rebuild replaced it). */
  closePr(projectId: string, number: number, comment: string): Promise<void>;
  /**
   * Open a PR reverting a squash merge when it is still the head of the default branch;
   * null when main moved on (the loop then asks an agent to write the revert).
   */
  revertMerge(
    projectId: string,
    merge: { sha: string; prNumber: number; title: string },
  ): Promise<GitHubPrRef | null>;
  /**
   * Whether a revert PR's head is exactly the inverse of the squash merge it reverts, by tree
   * comparison: its only parent is the merge and its tree is the merge's parent's. False for a
   * revert that had conflicts to resolve or changes anything else (it gets the normal review).
   */
  revertMatches(projectId: string, revert: { headSha: string; mergeSha: string }): Promise<boolean>;
  /**
   * Commit the vision file to the `codeden/vision` branch (from the default branch, or on top
   * of its open PR) and open or update that PR. Null when the file already matches.
   */
  shareVision(projectId: string, path: string, contents: string): Promise<GitHubPrRef | null>;
  /**
   * What the PR's failed checks printed at the end, for its agent; null when nobody has it. On
   * GitHub the agent reads the logs there.
   */
  failureOutput?(projectId: string, number: number): Promise<string | null>;
}

/** Branch the vision editor commits to. */
export const VISION_BRANCH = "codeden/vision";

const IMAGE_LINK = /\.(png|jpe?g|gif|webp)\?raw=true/i;
const TEST_OUTPUT = /<summary>Test output<\/summary>/i;
const LOGIN_TTL_MS = 10 * 60_000;

/** `FactoryGithub` over the real `GithubService` (Octokit, the PR/issue projections). */
export class GithubFactoryPort implements FactoryGithub {
  private login: { value: string | null; at: number } | null = null;
  /** `diffKeyAt`'s fingerprints per head commit. */
  private readonly diffKeys = new Map<string, string | null>();
  /** Head commit dates, per project and head (`ownerComment`). */
  private readonly headDates = new Map<string, string>();
  private limited?: GithubRateLimitError;

  /** A throttled batch must not fan out into a request per PR or commit.
   * Respect GitHub's reset time across factory passes on this connection. */
  private async request<T>(run: () => Promise<T>): Promise<T> {
    if (this.limited && Date.now() < this.limited.resetAt) throw this.limited;
    try {
      return await run();
    } catch (error) {
      if (error instanceof GithubRateLimitError && error.resetAt > (this.limited?.resetAt ?? 0))
        this.limited = error;
      throw error;
    }
  }

  constructor(
    private readonly github: GithubService,
    private readonly trackers: TrackerRegistry = github.trackers,
  ) {}

  /** The project's tracker; issue writes fail loudly when it has none, as GitHub did. */
  private async trackerFor(projectId: string): Promise<IssueTracker> {
    const tracker = await this.trackers.forProjectId(projectId);
    if (!tracker) throw conflict("This project has no issue tracker", "no_issue_tracker");
    return tracker;
  }

  async viewerLogin(): Promise<string | null> {
    if (this.login && Date.now() - this.login.at < LOGIN_TTL_MS) return this.login.value;
    const value = await this.github
      .connection()
      .then((c) => c.login)
      .catch(() => null);
    // Remember a failure only briefly, so trust comes back as soon as GitHub does.
    this.login = { value, at: value ? Date.now() : Date.now() - LOGIN_TTL_MS + 30_000 };
    return value;
  }

  async issueAuthor(projectId: string, number: number): Promise<IssueAuthor> {
    const tracker = await this.trackerFor(projectId);
    const author = await tracker.issueAuthor(number);
    return { login: author.login, association: author.association ?? "none" };
  }

  async commenters(projectId: string, number: number, opts: { pr: boolean }): Promise<Commenter[]> {
    const tracker = await this.trackers.forProjectId(projectId);
    if (!tracker) return [];
    const list = await tracker.commenters(number, opts);
    return list.map((c) => ({ login: c.login, association: c.association ?? "none" }));
  }

  canRun(projectId: string): boolean {
    try {
      this.github.githubRepo(projectId);
      return true;
    } catch {
      return false;
    }
  }

  async createIssue(projectId: string, req: { title: string; body: string; labels: string[] }) {
    const tracker = await this.trackerFor(projectId);
    const ref = await tracker.createIssue(req);
    if (ref.number === null) {
      throw new Error(`The issue tracker returned no issue number for ${ref.key}`);
    }
    return { number: ref.number, url: ref.url, title: ref.title };
  }

  async labelIssue(projectId: string, number: number, labels: string[]): Promise<void> {
    const tracker = await this.trackerFor(projectId);
    await tracker.setLabels(number, { add: labels, remove: [] });
  }

  async unlabelIssue(projectId: string, number: number, labels: string[]): Promise<void> {
    const tracker = await this.trackerFor(projectId);
    await tracker.setLabels(number, { add: [], remove: labels });
  }

  async comment(projectId: string, number: number, body: string): Promise<void> {
    const tracker = await this.trackerFor(projectId);
    await tracker.comment(number, body);
  }

  async labelApplications(projectId: string, number: number): Promise<GithubLabelApplication[]> {
    return labelApplications(this.github, projectId, number);
  }

  async closeIssue(projectId: string, number: number): Promise<void> {
    const tracker = await this.trackerFor(projectId);
    await this.request(() => tracker.setStatus(number, "completed"));
  }

  openIssues(projectId: string): GithubIssue[] {
    return this.github.data.issues(projectId, "open", 200);
  }

  issue(projectId: string, number: number): GithubIssue | null {
    return this.github.data.issue(projectId, number) ?? null;
  }

  completedIssues(projectId: string): Set<number> {
    return this.github.data.completedIssues(projectId);
  }

  prRef(projectId: string, number: number): GitHubPrRef | null {
    const pr = this.github.data.pr(projectId, number);
    return pr ? { number: pr.number, url: pr.url, state: pr.state, title: pr.title } : null;
  }

  mergedPrClosing(projectId: string, issueNumber: number): GitHubPrRef | null {
    const pr = this.github.data
      .prs(projectId, "closed", 200)
      .find((p) => p.state === "merged" && p.linkedIssues.includes(issueNumber));
    return pr ? { number: pr.number, url: pr.url, state: pr.state, title: pr.title } : null;
  }

  prForSession(projectId: string, sessionId: string, branch: string | null): GitHubPrRef | null {
    const matching = this.github.data
      .prs(projectId, "all", 200)
      .filter((p) => p.sessionId === sessionId || (branch !== null && p.headBranch === branch));
    // A session keeps its old merged PR after it opens a replacement: the open one is its PR.
    const pr = matching.find((p) => p.state === "open" || p.state === "draft") ?? matching[0];
    return pr ? { number: pr.number, url: pr.url, state: pr.state, title: pr.title } : null;
  }

  ciExpectation(projectId: string, pr: FactoryPr, reads?: PolicyReads) {
    return this.request(() => ciExpectation(this.github, projectId, pr, reads));
  }

  async prDetails(projectId: string, number: number): Promise<FactoryPr> {
    return this.request(async () => {
      const pr = await this.github.getPrDetails(githubPrId(projectId, number), { factory: true });
      return this.factoryPr(projectId, pr);
    });
  }

  async verificationReads(projectId: string, numbers: number[]) {
    const reads = await this.request(() => this.github.factoryPrReads(projectId, numbers));
    const batch = new Map<number, () => Promise<FactoryPr>>();
    for (const [number, read] of reads)
      batch.set(number, () => this.request(async () => this.factoryPr(projectId, await read())));
    return batch;
  }

  emptyRollups(projectId: string, shas: string[]) {
    return this.request(() => emptyRollups(this.github, projectId, shas));
  }

  private async factoryPr(projectId: string, pr: GithubPrDetails): Promise<FactoryPr> {
    // Read pinned to this read's head commit, so it is that head's (`diffKeyAt`).
    const diffKey = pr.headSha
      ? await prOps.diffKeyAt(this.github, projectId, pr.baseBranch, pr.headSha, this.diffKeys)
      : null;
    return {
      diffKey,
      ref: { number: pr.number, url: pr.url, state: pr.state, title: pr.title },
      title: pr.title,
      body: pr.body,
      headSha: pr.headSha,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      reportedChecks: pr.checks.total,
      checks: pr.checks.state,
      failedChecks: pr.checks.checks
        .filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion))
        .map((c) => c.name),
      mergeable: pr.mergeable,
      mergeState: pr.mergeState ?? "unknown",
      additions: pr.additions,
      deletions: pr.deletions,
      files: pr.files.map((f) => f.path),
      changedFiles: pr.changedFiles,
      renamedFrom: pr.files.flatMap((f) => (f.previousPath ? [f.previousPath] : [])),
      fileLines: pr.files.map((f) => ({
        path: f.path,
        ...(f.previousPath ? { previousPath: f.previousPath } : {}),
        lines: f.additions + f.deletions,
      })),
    };
  }

  async evidence(
    projectId: string,
    prNumber: number,
    issueNumber: number | null,
  ): Promise<PrEvidence> {
    const repo = this.github.githubRepo(projectId);
    const found: PrEvidence = { screenshots: false, testOutput: false };
    const viewer = (await this.viewerLogin())?.toLowerCase() ?? null;
    for (const number of [prNumber, ...(issueNumber ? [issueNumber] : [])]) {
      const comments = await this.github.client.run(async (o) =>
        o.paginate(o.rest.issues.listComments, {
          owner: repo.owner,
          repo: repo.repo,
          issue_number: number,
          per_page: 100,
        }),
      );
      // Only CodeDen's own evidence comments count (anyone can comment on a public repo).
      for (const c of comments) {
        const body = c.body ?? "";
        if (!body.startsWith(EVIDENCE_HEADING)) continue;
        if (viewer && c.user?.login?.toLowerCase() !== viewer) continue;
        if (IMAGE_LINK.test(body)) found.screenshots = true;
        if (TEST_OUTPUT.test(body)) found.testOutput = true;
      }
      if (found.screenshots && found.testOutput) break;
    }
    return found;
  }

  async ownerComment(
    projectId: string,
    prNumber: number,
    issueNumber: number | null,
    headSha: string | null,
  ): Promise<OwnerCommentRead> {
    const comment = await this.request(() =>
      commentOps.newestOwnerComment(this.github, projectId, [
        prNumber,
        ...(issueNumber ? [issueNumber] : []),
      ]),
    );
    const headAt = headSha ? await this.request(() => this.headDate(projectId, headSha)) : null;
    return { comment, headAt };
  }

  /** When the head commit was made (one API call per head, kept). */
  private async headDate(projectId: string, sha: string): Promise<string | null> {
    const key = `${projectId}:${sha}`;
    const known = this.headDates.get(key);
    if (known) return known;
    const repo = this.github.githubRepo(projectId);
    const date = await this.github.client.run(async (o) => {
      const commit = (
        await o.rest.repos.getCommit({ owner: repo.owner, repo: repo.repo, ref: sha })
      ).data;
      return commit.commit.committer?.date ?? commit.commit.author?.date ?? null;
    });
    if (date) this.headDates.set(key, date);
    return date;
  }

  async merge(projectId: string, number: number, opts: { sha: string | null; title: string }) {
    return this.request(() =>
      this.github.mergePr(githubPrId(projectId, number), {
        method: "squash",
        ...(opts.sha ? { sha: opts.sha } : {}),
        commitTitle: opts.title,
      }),
    );
  }

  async commitChecks(projectId: string, sha: string): Promise<CommitChecks> {
    return this.request(async () => (await this.checksFor(projectId, sha)).state);
  }

  async failedChecks(projectId: string, sha: string): Promise<string[]> {
    return (await this.checksFor(projectId, sha)).failed;
  }

  async mainHead(projectId: string) {
    const repo = this.github.githubRepo(projectId);
    const branch = await this.github.client.run(
      async (o) =>
        (
          await o.rest.repos.getBranch({
            owner: repo.owner,
            repo: repo.repo,
            branch: repo.defaultBranch,
          })
        ).data,
    );
    const { state, failed } = await this.checksFor(projectId, branch.commit.sha);
    return { sha: branch.commit.sha, checks: state, failed };
  }

  async mainHeadAt(projectId: string, at: string): Promise<MainHead | null> {
    const sha = await prOps.mainShaAt(this.github, projectId, at);
    if (!sha) return null;
    const { state, failed } = await this.checksFor(projectId, sha);
    return { sha, checks: state, failed };
  }

  behindBy(projectId: string, _number: number, headSha: string): Promise<number> {
    return prOps.behindBy(this.github, projectId, headSha);
  }

  mainSince(projectId: string, _number: number, headSha: string): Promise<MainSince> {
    return this.request(() => prOps.mainSince(this.github, projectId, headSha));
  }

  updateBranch(projectId: string, number: number, expectedHeadSha: string): Promise<void> {
    return this.request(() => prOps.updateBranch(this.github, projectId, number, expectedHeadSha));
  }

  stackBranch(
    projectId: string,
    number: number,
    headSha: string,
    expectedHeadSha: string,
  ): Promise<void> {
    return this.request(() =>
      prOps.stackBranch(this.github, projectId, number, headSha, expectedHeadSha),
    );
  }

  restoreBranch(
    projectId: string,
    number: number,
    headSha: string,
    expectedHeadSha: string,
  ): Promise<void> {
    return this.request(() =>
      prOps.restoreBranch(this.github, projectId, number, headSha, expectedHeadSha),
    );
  }

  closePr(projectId: string, number: number, comment: string): Promise<void> {
    return prOps.closePr(this.github, projectId, number, comment);
  }

  async shareVision(projectId: string, path: string, contents: string) {
    const { owner, repo: name, defaultBranch } = this.github.githubRepo(projectId);
    const ref = (pr: { number: number; html_url: string; title: string }): GitHubPrRef => ({
      number: pr.number,
      url: pr.html_url,
      state: "open",
      title: pr.title,
    });
    const result = await this.github.client.run(async (o) => {
      const open = (
        await o.rest.pulls.list({
          owner,
          repo: name,
          head: `${owner}:${VISION_BRANCH}`,
          state: "open",
          per_page: 1,
        })
      ).data[0];
      const parentRef = open ? `heads/${VISION_BRANCH}` : `heads/${defaultBranch}`;
      const parent = (await o.rest.git.getRef({ owner, repo: name, ref: parentRef })).data.object
        .sha;
      const parentTree = (await o.rest.git.getCommit({ owner, repo: name, commit_sha: parent }))
        .data.tree.sha;
      const tree = await o.rest.git.createTree({
        owner,
        repo: name,
        base_tree: parentTree,
        tree: [{ path, mode: "100644", type: "blob", content: contents }],
      });
      if (tree.data.sha === parentTree) return open ? ref(open) : null;
      const commit = await o.rest.git.createCommit({
        owner,
        repo: name,
        message: "docs: update the project vision\n\nSaved from the CodeDen vision editor.",
        tree: tree.data.sha,
        parents: [parent],
      });
      if (open) {
        await o.rest.git.updateRef({
          owner,
          repo: name,
          ref: `heads/${VISION_BRANCH}`,
          sha: commit.data.sha,
        });
        return ref(open);
      }
      // A stale branch from a merged or closed vision PR is reset onto the new commit.
      await o.rest.git
        .createRef({ owner, repo: name, ref: `refs/heads/${VISION_BRANCH}`, sha: commit.data.sha })
        .catch(() =>
          o.rest.git.updateRef({
            owner,
            repo: name,
            ref: `heads/${VISION_BRANCH}`,
            sha: commit.data.sha,
            force: true,
          }),
        );
      const pr = await o.rest.pulls.create({
        owner,
        repo: name,
        head: VISION_BRANCH,
        base: defaultBranch,
        title: "Update the project vision",
        body: `Commits \`${path}\`, saved from the CodeDen vision editor. The factory reads the vision from the local checkout right away; merging this shares it with agent worktrees, which start from \`${defaultBranch}\`.`,
      });
      return ref(pr.data);
    });
    this.github.sync.soon(projectId);
    return result;
  }

  revertMerge(projectId: string, merge: { sha: string; prNumber: number; title: string }) {
    return revertOps.revertMerge(this.github, projectId, merge);
  }

  revertMatches(projectId: string, revert: { headSha: string; mergeSha: string }) {
    return revertOps.revertMatches(this.github, projectId, revert);
  }

  private async checksFor(
    projectId: string,
    sha: string,
  ): Promise<{ state: CommitChecks; failed: string[] }> {
    const repo = this.github.githubRepo(projectId);
    try {
      return await this.github.client.run(async (o) => {
        const [combined, runs] = await Promise.all([
          o.rest.repos.getCombinedStatusForRef({ owner: repo.owner, repo: repo.repo, ref: sha }),
          o.rest.checks.listForRef({ owner: repo.owner, repo: repo.repo, ref: sha, per_page: 100 }),
        ]);
        const states: Array<{ name: string; state: "success" | "failure" | "pending" }> = [
          ...combined.data.statuses.map((s) => ({
            name: s.context,
            state:
              s.state === "success"
                ? ("success" as const)
                : s.state === "pending"
                  ? ("pending" as const)
                  : ("failure" as const),
          })),
          ...runs.data.check_runs.map((r) => ({
            name: r.name,
            state:
              r.status !== "completed"
                ? ("pending" as const)
                : ["success", "neutral", "skipped"].includes(r.conclusion ?? "")
                  ? ("success" as const)
                  : ("failure" as const),
          })),
        ];
        const failed = states.filter((s) => s.state === "failure").map((s) => s.name);
        if (states.length === 0) return { state: "none" as const, failed };
        if (failed.length > 0) return { state: "failure" as const, failed };
        if (states.some((s) => s.state === "pending")) return { state: "pending" as const, failed };
        return { state: "success" as const, failed };
      });
    } catch (error) {
      if (error instanceof GithubRateLimitError) throw error;
      throw new Error(`checks for ${sha.slice(0, 7)}: ${errorMessage(error)}`);
    }
  }
}
