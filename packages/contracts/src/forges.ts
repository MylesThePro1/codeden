import { z } from "zod";
import { Timestamp } from "./common";
import { GithubChecksSummary, GithubIssue, GithubPr } from "./github";
import { TrackerIssueStatus } from "./issue-tracker";

/**
 * Forges: where a project's code lives, parsed from its `origin` remote.
 *
 * This is the additive half of the issue-tracker seam (upstream #720, fork #180): a project
 * keeps its existing `kind` for now, and `ProjectDetection.forge` names the host. CodeDen's own
 * GitHub service is the only forge wired into the product today; Azure DevOps has detection and
 * a read-only API path (`apps/server/src/services/forges/azure/`), and the other forges
 * (GitLab, Bitbucket, Gitea) are tracked in the fork's issues #187, #188 and #191.
 */
export const ForgeKind = z.enum(["github", "azure_devops"]);
export type ForgeKind = z.infer<typeof ForgeKind>;

/** GitHub coordinates parsed from a remote URL. */
export const GitHubRemoteRef = z.object({
  kind: z.literal("github"),
  owner: z.string().min(1),
  repo: z.string().min(1),
});
export type GitHubRemoteRef = z.infer<typeof GitHubRemoteRef>;

/** Bitbucket Cloud coordinates parsed from a remote URL (its owner is a workspace). */
export const BitbucketRemoteRef = z.object({
  kind: z.literal("bitbucket"),
  workspace: z.string().min(1),
  repo: z.string().min(1),
});
export type BitbucketRemoteRef = z.infer<typeof BitbucketRemoteRef>;

/**
 * Azure DevOps repository coordinates parsed from a remote URL.
 *
 * `baseUrl` is the collection origin the REST API hangs off, without a trailing slash:
 * `https://dev.azure.com/<org>` for the cloud, `https://<org>.visualstudio.com` for a legacy
 * cloud URL, and `https://<server>[/tfs]/<collection>` for Azure DevOps Server (on-prem).
 * `organization` is the cloud organization or the on-prem collection's name.
 */
export const AzureDevOpsRepo = z.object({
  kind: z.literal("azure_devops"),
  organization: z.string().min(1),
  project: z.string().min(1),
  repo: z.string().min(1),
  baseUrl: z.string().min(1),
  /** The remote as stored, credentials removed. */
  remoteUrl: z.string().min(1),
});
export type AzureDevOpsRepo = z.infer<typeof AzureDevOpsRepo>;

/** A project's code host, parsed from its remote URL. */
export const ForgeRemote = z.discriminatedUnion("kind", [
  GitHubRemoteRef,
  BitbucketRemoteRef,
  AzureDevOpsRepo,
]);
export type ForgeRemote = z.infer<typeof ForgeRemote>;

const GITHUB_PATTERNS = [
  /^https?:\/\/(?:[^@/]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i,
  /^ssh:\/\/git@github\.com(?::\d+)?\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
];

/** `owner/repo` from a GitHub remote URL (https, ssh or scp-style); null for other hosts. */
export function parseGitHubRemote(url: string): { owner: string; repo: string } | null {
  const trimmed = url.trim();
  for (const pattern of GITHUB_PATTERNS) {
    const m = pattern.exec(trimmed);
    if (m?.[1] && m[2]) return { owner: m[1], repo: m[2] };
  }
  return null;
}

const BITBUCKET_PATTERNS = [
  /^https?:\/\/(?:[^@/]+@)?bitbucket\.org\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^git@bitbucket\.org:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i,
  /^ssh:\/\/git@bitbucket\.org(?::\d+)?\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
];

/**
 * `workspace/repo` from a Bitbucket Cloud remote URL (https, ssh or scp-style); null for other
 * hosts. Bitbucket's owner is called a workspace; ssh clones use `git@bitbucket.org:<ws>/<repo>`.
 */
export function parseBitbucketRemote(url: string): { workspace: string; repo: string } | null {
  const trimmed = url.trim();
  for (const pattern of BITBUCKET_PATTERNS) {
    const m = pattern.exec(trimmed);
    if (m?.[1] && m[2]) return { workspace: m[1], repo: m[2] };
  }
  return null;
}

/** Decode a URL path segment; Azure project names may be percent-encoded. */
function segment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The URL without embedded credentials, query or fragment, for storing and showing. */
function cleanUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return raw.trim();
  }
}

/**
 * Azure DevOps coordinates from a remote URL, or null.
 *
 * Understood forms:
 * - `https://dev.azure.com/<org>/<project>/_git/<repo>`
 * - `https://<org>.visualstudio.com/<project>/_git/<repo>` (legacy cloud)
 * - `https://<server>[/tfs]/<collection>/<project>/_git/<repo>` (Azure DevOps Server)
 * - `git@ssh.dev.azure.com:v3/<org>/<project>/<repo>`
 *
 * Anything with an `_git` path segment is read as Azure DevOps: `_git` is Azure's own
 * convention, and on-prem servers have no fixed host name.
 */
export function parseAzureDevOpsRemote(url: string): AzureDevOpsRepo | null {
  const trimmed = url.trim();
  const ssh =
    /^(?:[^@\s]+@)?ssh\.dev\.azure\.com:v3\/([^/\s]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      trimmed,
    );
  if (ssh?.[1] && ssh[2] && ssh[3]) {
    const organization = segment(ssh[1]);
    return {
      kind: "azure_devops",
      organization,
      project: segment(ssh[2]),
      repo: segment(ssh[3]),
      baseUrl: `https://dev.azure.com/${organization}`,
      remoteUrl: trimmed,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  const gitAt = segments.lastIndexOf("_git");
  // Needs a project before `_git` and exactly one repository after it.
  if (gitAt < 1 || gitAt !== segments.length - 2) return null;
  const project = segment(segments[gitAt - 1] as string);
  const repo = segment(segments[gitAt + 1] as string).replace(/\.git$/i, "");
  if (!project || !repo) return null;
  const prefix = segments.slice(0, gitAt - 1).map(segment);
  const host = parsed.hostname.toLowerCase();
  if (host === "dev.azure.com") {
    if (prefix.length !== 1) return null;
    const organization = prefix[0] as string;
    return {
      kind: "azure_devops",
      organization,
      project,
      repo,
      baseUrl: `https://dev.azure.com/${organization}`,
      remoteUrl: cleanUrl(trimmed),
    };
  }
  if (host.endsWith(".visualstudio.com")) {
    if (prefix.length !== 0) return null;
    return {
      kind: "azure_devops",
      organization: host.slice(0, -".visualstudio.com".length),
      project,
      repo,
      baseUrl: `${parsed.protocol}//${parsed.host}`,
      remoteUrl: cleanUrl(trimmed),
    };
  }
  // Azure DevOps Server: the collection is whatever sits before the project (`/tfs/<collection>`
  // on many installs, nothing on single-collection ones).
  const organization = prefix.at(-1) ?? host;
  const baseUrl = `${parsed.protocol}//${parsed.host}${prefix.length ? `/${prefix.join("/")}` : ""}`;
  return {
    kind: "azure_devops",
    organization,
    project,
    repo,
    baseUrl,
    remoteUrl: cleanUrl(trimmed),
  };
}

/** The forge a remote URL belongs to, or null when it is not a known forge. */
export function parseForgeRemote(url: string): ForgeRemote | null {
  const github = parseGitHubRemote(url);
  if (github) return { kind: "github", ...github };
  const bitbucket = parseBitbucketRemote(url);
  if (bitbucket) return { kind: "bitbucket", ...bitbucket };
  return parseAzureDevOpsRemote(url);
}

/** `owner/repo`, `workspace/repo`, or `organization/project/repo` for Azure DevOps. */
export function forgeRepoLabel(ref: ForgeRemote): string {
  if (ref.kind === "github") return `${ref.owner}/${ref.repo}`;
  if (ref.kind === "bitbucket") return `${ref.workspace}/${ref.repo}`;
  return `${ref.organization}/${ref.project}/${ref.repo}`;
}

// ---------------------------------------------------------------- Azure DevOps read API

/** One repository of an Azure DevOps project, as the read path lists it. */
export const AzureRepository = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  defaultBranch: z.string().nullable(),
  webUrl: z.string().nullable(),
});
export type AzureRepository = z.infer<typeof AzureRepository>;

/** `GET /api/forges/azure/status`: whether a PAT is saved, never its value. */
export const AzureConnection = z.object({
  configured: z.boolean(),
  backend: z.enum(["keyring", "memory"]),
  message: z.string().nullable(),
});
export type AzureConnection = z.infer<typeof AzureConnection>;

/** `GET /api/forges/azure/projects/:id`: the project folder's Azure remote, if any. */
export const AzureRepoResponse = z.object({ repo: AzureDevOpsRepo.nullable() });
export type AzureRepoResponse = z.infer<typeof AzureRepoResponse>;

/** `GET /api/forges/azure/projects/:id/repositories`. */
export const AzureRepositoriesResponse = z.object({
  repo: AzureDevOpsRepo,
  repositories: z.array(AzureRepository),
});

/** Query for the read lists: open PRs by default, a page of at most 200. */
export const AzureListQuery = z.object({
  state: z.enum(["open", "closed", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AzureListQuery = z.infer<typeof AzureListQuery>;

/** `GET /api/forges/azure/projects/:id/pull-requests`: GitHub-shaped PRs from Azure. */
export const AzurePullRequestsResponse = z.object({
  repo: AzureDevOpsRepo,
  prs: z.array(GithubPr),
});
export type AzurePullRequestsResponse = z.infer<typeof AzurePullRequestsResponse>;

/** `GET /api/forges/azure/projects/:id/work-items`: GitHub-shaped issues from Azure. */
export const AzureWorkItemsResponse = z.object({
  repo: AzureDevOpsRepo,
  issues: z.array(GithubIssue),
});
export type AzureWorkItemsResponse = z.infer<typeof AzureWorkItemsResponse>;

/** `GET /api/forges/azure/projects/:id/builds`: builds as a PR-style checks summary. */
export const AzureBuildsResponse = z.object({
  repo: AzureDevOpsRepo,
  checks: GithubChecksSummary,
});
export type AzureBuildsResponse = z.infer<typeof AzureBuildsResponse>;

/** `POST /api/forges/azure/projects/:id/pull-requests`: a new Azure pull request. */
export const AzureCreatePullRequestRequest = z.object({
  title: z.string().min(1).max(256),
  /** Azure calls it the description; optional and defaults to empty. */
  description: z.string().max(65_000).optional(),
  /** Branch name (`feature/x`) or full ref (`refs/heads/feature/x`). */
  sourceBranch: z.string().min(1),
  /** Branch name (`main`) or full ref (`refs/heads/main`). */
  targetBranch: z.string().min(1),
  draft: z.boolean().optional(),
});
export type AzureCreatePullRequestRequest = z.infer<typeof AzureCreatePullRequestRequest>;

/** A created (or merged) Azure pull request in the GitHub shape, with its repository. */
export const AzurePullRequestResponse = z.object({
  repo: AzureDevOpsRepo,
  pr: GithubPr,
});
export type AzurePullRequestResponse = z.infer<typeof AzurePullRequestResponse>;

/** One comment on an Azure pull request thread. */
export const AzurePullRequestComment = z.object({
  id: z.int(),
  author: z.string().nullable(),
  body: z.string(),
  createdAt: Timestamp,
  url: z.string().nullable(),
});
export type AzurePullRequestComment = z.infer<typeof AzurePullRequestComment>;

/** `POST .../pull-requests/:number/comments`: one comment on an Azure pull request. */
export const AzurePullRequestCommentRequest = z.object({
  body: z.string().min(1).max(65_000),
});
export type AzurePullRequestCommentRequest = z.infer<typeof AzurePullRequestCommentRequest>;

/** `POST .../pull-requests/:number/comments`: the posted comment. */
export const AzurePullRequestCommentResponse = z.object({
  repo: AzureDevOpsRepo,
  comment: AzurePullRequestComment,
});
export type AzurePullRequestCommentResponse = z.infer<typeof AzurePullRequestCommentResponse>;

/** `GET .../pull-requests/:number/comments`: every comment thread's comments. */
export const AzurePullRequestCommentsResponse = z.object({
  repo: AzureDevOpsRepo,
  comments: z.array(AzurePullRequestComment),
});
export type AzurePullRequestCommentsResponse = z.infer<typeof AzurePullRequestCommentsResponse>;

/** `POST .../pull-requests/:number/merge`: complete an Azure pull request. */
export const AzureMergePullRequestRequest = z.object({
  /** Azure's `mergeCommitMessage`. */
  commitMessage: z.string().max(65_000).optional(),
  deleteSourceBranch: z.boolean().default(false),
  transitionWorkItems: z.boolean().default(false),
  bypassPolicy: z.boolean().default(false),
});
export type AzureMergePullRequestRequest = z.infer<typeof AzureMergePullRequestRequest>;

// ------------------------------------------------------- Azure issue tracker (the tracker seam)

/** Query for the Azure work-item list read through the issue-tracker port. */
export const AzureIssueListQuery = z.object({
  state: z.enum(["open", "closed", "all"]).default("open"),
  /** Comma-separated tags; a work item must carry all of them. */
  labels: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AzureIssueListQuery = z.infer<typeof AzureIssueListQuery>;

/** `POST .../issues`: a new Azure work item (its type defaults to Task). */
export const AzureCreateIssueRequest = z.object({
  title: z.string().min(1),
  body: z.string().default(""),
  labels: z.array(z.string()).default([]),
});
export type AzureCreateIssueRequest = z.infer<typeof AzureCreateIssueRequest>;

/** `POST .../issues/:number/comments`: one comment on a work item. */
export const AzureCommentRequest = z.object({ body: z.string().min(1) });
export type AzureCommentRequest = z.infer<typeof AzureCommentRequest>;

/** `PATCH .../issues/:number`: tags and/or status, the writes the tracker port supports. */
export const AzureUpdateIssueRequest = z.object({
  labels: z.object({ add: z.array(z.string()), remove: z.array(z.string()) }).optional(),
  status: TrackerIssueStatus.optional(),
});
export type AzureUpdateIssueRequest = z.infer<typeof AzureUpdateIssueRequest>;
