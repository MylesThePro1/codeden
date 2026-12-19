import { z } from "zod";

/**
 * Bitbucket Cloud (§9): repository coordinates, the connection surface and what this slice can
 * read. Issues, pull requests and checks reuse the existing `Github*` projection shapes
 * (`GithubIssue`, `GithubPr`, `GithubChecksSummary`, `GithubSyncStatus`): the data shape is
 * forge-neutral even though the contract names are historical. Renaming them is the shared
 * forge-seam question, not something this slice decides.
 */

/** Bitbucket Cloud repository coordinates for a `bitbucket` project. */
export const BitbucketRepo = z.object({
  /** The workspace (Bitbucket's owner: a user or team slug). */
  workspace: z.string().min(1),
  repo: z.string().min(1),
  remoteUrl: z.string().min(1),
  defaultBranch: z.string().min(1),
});
export type BitbucketRepo = z.infer<typeof BitbucketRepo>;

/**
 * Where a Bitbucket token came from. There is no official Bitbucket CLI to delegate to like
 * `gh`, so this slice reads only a token the user stored in the OS keychain.
 */
export const BitbucketTokenSource = z.enum(["keychain"]);
export type BitbucketTokenSource = z.infer<typeof BitbucketTokenSource>;

/**
 * What this slice can and cannot read from Bitbucket Cloud, so a gap is named instead of
 * looking like an empty result. Bitbucket Cloud has no GraphQL check rollup: checks are
 * summarised from the head commit's statuses (which Pipelines also reports), without
 * check-run timing, annotations or step details.
 */
export const BitbucketCapabilities = z.object({
  /** Issues listing and detail (projected into `github_issues`). */
  issues: z.boolean(),
  /** Pull request listing and detail (projected into `github_prs`). */
  pullRequests: z.boolean(),
  /** Checks come from commit statuses; there is no GraphQL rollup. */
  commitStatuses: z.boolean(),
  /** Pipeline step logs, stages and task details are not read. */
  pipelineSteps: z.boolean(),
  /** Bitbucket statuses carry no started/completed times like GitHub check runs. */
  checkTimings: z.boolean(),
  /** Mergeability is not exposed like GitHub's merge state; it stays `unknown`. */
  mergeState: z.boolean(),
  /** Merge, comment, approve and review writes. */
  writes: z.boolean(),
  /** Author association / repository permission for the factory's author trust. */
  authorTrust: z.boolean(),
});
export type BitbucketCapabilities = z.infer<typeof BitbucketCapabilities>;

/** What this slice reads today: the gaps above are false on purpose. */
export const BITBUCKET_CAPABILITIES: BitbucketCapabilities = {
  issues: true,
  pullRequests: true,
  commitStatuses: true,
  pipelineSteps: false,
  checkTimings: false,
  mergeState: false,
  writes: false,
  authorTrust: false,
};
