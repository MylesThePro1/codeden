import type {
  GithubIssue,
  GithubIssueComment,
  GithubIssueDetails,
  TrackerIssue,
  TrackerIssueDetails,
} from "@codeden/contracts";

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

/** The GitHub issue shape from a tracker-neutral issue; null when it has no numeric id. */
export function fromTrackerIssue(issue: TrackerIssue): GithubIssue | null {
  if (issue.number === null) return null;
  return {
    projectId: issue.projectId,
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
    stateReason: issue.stateReason,
    sessionIds: issue.sessionIds,
  };
}

/** The GitHub issue-details shape from a tracker-neutral issue with comments. */
export function fromTrackerIssueDetails(issue: TrackerIssueDetails): GithubIssueDetails | null {
  const base = fromTrackerIssue(issue);
  if (!base) return null;
  const recentComments: GithubIssueComment[] = issue.recentComments.map((c) => ({
    id: c.id,
    author: c.author,
    body: c.body,
    createdAt: c.createdAt,
    url: c.url,
  }));
  return { ...base, recentComments };
}
