import { forgeOf, type GitHubRepo, type GithubConnection } from "@codeden/contracts";
import { conflict } from "../errors";
import type { ConditionalResult, GithubClient } from "./client";
import type { RestIssue } from "./diff";
import { GithubForge } from "./forge-github";
import type { FetchedPr } from "./graphql";

/**
 * The forge seam (§9 Forges): everything the issue/PR sync asks of the host behind a `github`
 * project, in the shapes the GitHub code already uses (REST issues and comments, GraphQL pull
 * request nodes). `GithubForge` is GitHub over Octokit; `GiteaForge` maps Gitea's REST API to
 * the same shapes. The projections, events and routes above it don't know which one they talk
 * to. This is the read side only: factory and write operations stay on GitHub in this slice.
 */

/** A comment on an issue or pull request conversation, as GitHub's REST API lists it. */
export interface RestComment {
  id: number;
  user: { login: string } | null;
  body?: string | null;
  created_at: string;
  html_url: string;
}

export interface Forge {
  /** Whether the host can be reached with the user's login, and as whom. */
  connection(): Promise<GithubConnection>;

  // ------------------------------------------------------------ issues
  getIssue(repo: GitHubRepo, number: number): Promise<RestIssue>;
  /** Conversation comments, oldest first: the first page, or `all` of them; `since` filters. */
  listComments(
    repo: GitHubRepo,
    number: number,
    opts?: { since?: string; all?: boolean },
  ): Promise<RestComment[]>;
  /** The first import: open issues and PRs, plus those closed since `closedSince`. */
  baselineIssues(repo: GitHubRepo, closedSince: string): Promise<RestIssue[]>;
  /**
   * One page (1-based, 100 per page where the host allows) of the issues and PRs updated since
   * `since` (all when null), oldest first. `etag` makes it a conditional read where the host
   * supports one (`304`: nothing changed).
   */
  changedIssues(
    repo: GitHubRepo,
    since: string | null,
    etag: string | undefined,
    page: number,
  ): Promise<ConditionalResult<RestIssue[]>>;
  /** The issue's web URL. */
  issueUrl(repo: GitHubRepo, number: number): string;

  // ------------------------------------------------------------ pull requests
  /** PRs by number, as GraphQL pull request nodes; missing numbers are left out. */
  pullRequests(repo: GitHubRepo, numbers: number[]): Promise<FetchedPr[]>;
}

/** Where `forgeFor` finds each host: GitHub's client, and Gitea forges per server. */
export interface ForgeSource {
  client: GithubClient;
  /** Gitea forges; absent where only GitHub is wired (tests that fake GitHub alone). */
  gitea?: { forge(serverUrl: string): Forge };
}

/** One GitHub forge per client, so its remembered login lives as long as the client. */
const githubForges = new WeakMap<GithubClient, Forge>();

/** The GitHub forge over `source.client`. */
export function githubForge(source: ForgeSource): Forge {
  let forge = githubForges.get(source.client);
  if (!forge) {
    forge = new GithubForge(source.client);
    githubForges.set(source.client, forge);
  }
  return forge;
}

/**
 * The forge of a repository: GitHub over `source.client`, or the Gitea server the user chose.
 * A Gitea repository without its server (or without Gitea wired) is refused, never sent to
 * GitHub.
 */
export function forgeFor(
  source: ForgeSource,
  repo: Pick<GitHubRepo, "forge" | "serverUrl">,
): Forge {
  if (forgeOf(repo) === "gitea") {
    if (!repo.serverUrl || !source.gitea) {
      throw conflict(
        "This Gitea project has no server; pick Gitea again in its settings",
        "no_forge",
      );
    }
    return source.gitea.forge(repo.serverUrl);
  }
  return githubForge(source);
}
