import type { GithubIssue, TrackerIssue } from "@codeden/contracts";

/**
 * The forge projection in the tracker-neutral issue shape. GitHub and Azure DevOps both
 * number their issues, so the key is `#<number>`; an adapter passes its own `tracker` name
 * and, where the backend has one, its external id.
 */
export function toTrackerIssue(
  issue: GithubIssue,
  tracker: string,
  externalId: string | null = null,
): TrackerIssue {
  return {
    projectId: issue.projectId,
    tracker,
    externalId,
    key: `#${issue.number}`,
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
