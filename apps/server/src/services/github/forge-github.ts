import type { GithubConnection } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../errors";
import type { ConditionalResult, GithubClient } from "./client";
import type { RestIssue } from "./diff";
import type { Forge, RestComment } from "./forge";
import { type FetchedPr, fetchPullRequests } from "./graphql";

/** How many open pages the first import reads (100 issues and PRs each). */
const BASELINE_OPEN_PAGES = 5;

/** GitHub behind the forge seam: Octokit and GraphQL through `GithubClient`. */
export class GithubForge implements Forge {
  private login: { value: string; token: string } | null = null;

  constructor(private readonly client: GithubClient) {}

  async connection(): Promise<GithubConnection> {
    const auth = this.client.auth;
    const token = await auth.token();
    if (!token) {
      return {
        connected: false,
        source: null,
        login: null,
        message: auth.lastReason() ?? "GitHub is not connected",
      };
    }
    if (this.login?.token !== token.value) {
      try {
        const login = await this.client.run(
          async (o) => (await o.rest.users.getAuthenticated()).data.login,
        );
        this.login = { value: login, token: token.value };
      } catch (error) {
        const message = error instanceof ServiceError ? error.message : errorMessage(error);
        return { connected: false, source: token.source, login: null, message };
      }
    }
    return {
      connected: true,
      source: token.source,
      login: this.login?.value ?? null,
      message: null,
    };
  }

  getIssue(repo: { owner: string; repo: string }, number: number): Promise<RestIssue> {
    return this.client.run(async (octokit) => {
      const res = await octokit.rest.issues.get({
        owner: repo.owner,
        repo: repo.repo,
        issue_number: number,
      });
      return res.data as RestIssue;
    });
  }

  listComments(
    repo: { owner: string; repo: string },
    number: number,
    opts: { since?: string; all?: boolean } = {},
  ): Promise<RestComment[]> {
    return this.client.run(async (o) => {
      const params = {
        owner: repo.owner,
        repo: repo.repo,
        issue_number: number,
        per_page: 100,
        ...(opts.since ? { since: opts.since } : {}),
      };
      if (opts.all) return o.paginate(o.rest.issues.listComments, params);
      return (await o.rest.issues.listComments(params)).data;
    });
  }

  baselineIssues(repo: { owner: string; repo: string }, closedSince: string): Promise<RestIssue[]> {
    return this.client.run(async (octokit) => {
      const listed: RestIssue[] = [];
      for (let page = 1; page <= BASELINE_OPEN_PAGES; page++) {
        const res = await octokit.rest.issues.listForRepo({
          owner: repo.owner,
          repo: repo.repo,
          state: "open",
          per_page: 100,
          page,
        });
        listed.push(...(res.data as RestIssue[]));
        if (res.data.length < 100) break;
      }
      const closed = await octokit.rest.issues.listForRepo({
        owner: repo.owner,
        repo: repo.repo,
        state: "closed",
        sort: "updated",
        since: closedSince,
        per_page: 100,
      });
      listed.push(...(closed.data as RestIssue[]));
      return listed;
    });
  }

  changedIssues(
    repo: { owner: string; repo: string },
    since: string | null,
    etag: string | undefined,
    page = 1,
  ): Promise<ConditionalResult<RestIssue[]>> {
    return this.client.conditionalGet<RestIssue[]>(
      "GET /repos/{owner}/{repo}/issues",
      {
        owner: repo.owner,
        repo: repo.repo,
        state: "all",
        sort: "updated",
        direction: "asc",
        per_page: 100,
        ...(since ? { since } : {}),
        ...(page > 1 ? { page } : {}),
      },
      etag,
    );
  }

  issueUrl(repo: { owner: string; repo: string }, number: number): string {
    return `https://github.com/${repo.owner}/${repo.repo}/issues/${number}`;
  }

  pullRequests(repo: { owner: string; repo: string }, numbers: number[]): Promise<FetchedPr[]> {
    return fetchPullRequests(this.client, repo.owner, repo.repo, numbers);
  }
}
