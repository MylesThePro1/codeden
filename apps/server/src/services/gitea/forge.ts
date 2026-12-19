import type { GithubAuthorAssociation, GithubConnection } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../errors";
import type { ConditionalResult } from "../github/client";
import type { RestIssue } from "../github/diff";
import type { Forge, RestComment } from "../github/forge";
import type { FetchedPr } from "../github/graphql";
import type { GiteaClient } from "./client";
import {
  type GiteaCombinedStatus,
  type GiteaIssue,
  type GiteaPrCommit,
  type GiteaPull,
  type GiteaReview,
  loginOf,
  toGqlPullRequest,
  toRestComment,
  toRestIssue,
} from "./mapping";

/** How many open pages the first import reads (50 issues and PRs each). */
const BASELINE_OPEN_PAGES = 10;
/** How long a collaborator's permission is remembered. */
const PERMISSION_TTL_MS = 5 * 60_000;

const path = (repo: { owner: string; repo: string }, rest = "") =>
  `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}${rest}`;

/**
 * A Gitea (or Forgejo) server behind the forge seam (§9 Forges), with the user's Gitea login.
 * Answers are mapped to the GitHub shapes (`mapping.ts`). Trust fails closed: an author's write
 * access comes from the repository's collaborator permission, and any error or unknown answer
 * means no access.
 */
export class GiteaForge implements Forge {
  private readonly permissions = new Map<string, { value: GithubAuthorAssociation; at: number }>();

  constructor(
    readonly client: GiteaClient,
    private readonly now: () => number = Date.now,
  ) {}

  async connection(): Promise<GithubConnection> {
    try {
      const user = await this.client.request<{ login?: string; username?: string }>("/user");
      return {
        connected: true,
        source: (await this.client.auth.cli()) ?? "keychain",
        login: loginOf(user),
        message: null,
      };
    } catch (error) {
      const message = error instanceof ServiceError ? error.message : errorMessage(error);
      return { connected: false, source: null, login: null, message };
    }
  }

  // ------------------------------------------------------------ issues

  async getIssue(repo: { owner: string; repo: string }, number: number): Promise<RestIssue> {
    return toRestIssue(await this.client.request<GiteaIssue>(path(repo, `/issues/${number}`)));
  }

  async listComments(
    repo: { owner: string; repo: string },
    number: number,
    opts: { since?: string; all?: boolean } = {},
  ): Promise<RestComment[]> {
    const comments = await this.client.paginate<{
      id: number;
      body?: string | null;
      user?: { login?: string | null; username?: string | null } | null;
      created_at: string;
      html_url: string;
    }>(path(repo, `/issues/${number}/comments`), { since: opts.since });
    return comments.map(toRestComment);
  }

  async baselineIssues(
    repo: { owner: string; repo: string },
    closedSince: string,
  ): Promise<RestIssue[]> {
    const open = await this.client.paginate<GiteaIssue>(
      path(repo, "/issues"),
      { state: "open" },
      BASELINE_OPEN_PAGES,
    );
    const closed = await this.client.paginate<GiteaIssue>(
      path(repo, "/issues"),
      { state: "closed", since: closedSince },
      2,
    );
    return [...open, ...closed].map(toRestIssue);
  }

  async changedIssues(
    repo: { owner: string; repo: string },
    since: string | null,
    _etag?: string,
    page = 1,
  ): Promise<ConditionalResult<RestIssue[]>> {
    // The first page lists everything (Gitea pages by 50 at most), so later pages are empty.
    if (page > 1) return { status: 200, data: [], etag: null };
    // No conditional reads: every poll lists what changed since the cursor, oldest first.
    const listed = await this.client.paginate<GiteaIssue>(path(repo, "/issues"), {
      state: "all",
      since: since ?? undefined,
    });
    const data = listed.map(toRestIssue).sort((a, b) => a.updated_at.localeCompare(b.updated_at));
    return { status: 200, data, etag: null };
  }

  issueUrl(repo: { owner: string; repo: string }, number: number): string {
    return `${this.client.serverUrl}/${repo.owner}/${repo.repo}/issues/${number}`;
  }

  // ------------------------------------------------------------ pull requests

  /** One REST read per PR, plus its reviews, commits and head status. */
  async pullRequests(
    repo: { owner: string; repo: string },
    numbers: number[],
  ): Promise<FetchedPr[]> {
    const viewer = (await this.connection()).login;
    const out: FetchedPr[] = [];
    for (const number of [...new Set(numbers)]) {
      let pull: GiteaPull;
      try {
        pull = await this.client.request<GiteaPull>(path(repo, `/pulls/${number}`));
      } catch (error) {
        if (error instanceof ServiceError && error.code === "github_not_found") continue;
        throw error;
      }
      const [reviews, commits, status] = await Promise.all([
        this.client.paginate<GiteaReview>(path(repo, `/pulls/${number}/reviews`), {}, 4),
        this.client.paginate<GiteaPrCommit>(path(repo, `/pulls/${number}/commits`), {}, 4),
        pull.head.sha
          ? this.client
              .request<GiteaCombinedStatus | null>(
                path(repo, `/commits/${encodeURIComponent(pull.head.sha)}/status`),
              )
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      const reviewers = new Set(reviews.map((r) => loginOf(r.user)).filter((l) => l !== null));
      const associations = new Map<string, GithubAuthorAssociation>();
      for (const login of reviewers) associations.set(login, await this.association(repo, login));
      const node = toGqlPullRequest({
        pull,
        reviews,
        commits,
        status,
        association: (login) => (login ? (associations.get(login) ?? "none") : "none"),
      });
      out.push({ node, viewer });
    }
    return out;
  }

  /**
   * An account's relation to the repository from its collaborator permission: the repository's
   * owner, `collaborator` for write or admin access, else `none`. Errors and unknown answers are
   * `none`, and are not remembered, so trust comes back when the server does.
   */
  async association(
    repo: { owner: string; repo: string },
    login: string,
  ): Promise<GithubAuthorAssociation> {
    if (login.toLowerCase() === repo.owner.toLowerCase()) return "owner";
    const key = `${repo.owner}/${repo.repo}:${login}`.toLowerCase();
    const known = this.permissions.get(key);
    if (known && this.now() - known.at < PERMISSION_TTL_MS) return known.value;
    try {
      const res = await this.client.request<{ permission?: string | null }>(
        path(repo, `/collaborators/${encodeURIComponent(login)}/permission`),
      );
      const permission = (res?.permission ?? "").toLowerCase();
      const value: GithubAuthorAssociation = ["owner", "admin", "write"].includes(permission)
        ? "collaborator"
        : "none";
      this.permissions.set(key, { value, at: this.now() });
      return value;
    } catch {
      return "none";
    }
  }
}
