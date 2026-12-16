import type { GithubAuthorAssociation, GithubLabelApplication } from "@codeden/contracts";
import type { GithubService } from "../github/github-service";
import { authorAssociation } from "../github/graphql";
import { isCodedenComment } from "../github/issues";
import type { Commenter } from "./github-port";

/**
 * Who commented on an issue or pull request, for the factory's trust checks (`comment-trust.ts`):
 * on a public repository anyone can comment, and builders and reviewers read what they wrote.
 */

/** What GitHub's comment and review listings say about their author. */
interface Authored {
  user?: { login: string } | null;
  author_association?: string | null;
}

const commenter = (c: Authored): Commenter => ({
  login: c.user?.login ?? null,
  association: authorAssociation(c.author_association),
});

/**
 * One entry per comment on the issue or pull request's conversation and, for a pull request
 * (`pr`), per review and review comment.
 */
export async function commenters(
  github: GithubService,
  projectId: string,
  number: number,
  pr: boolean,
): Promise<Commenter[]> {
  const { owner, repo } = github.githubRepo(projectId);
  return github.client.run(async (o) => {
    const page = { owner, repo, per_page: 100 } as const;
    const conversation = await o.paginate(o.rest.issues.listComments, {
      ...page,
      issue_number: number,
    });
    if (!pr) return conversation.map(commenter);
    const [reviews, inline] = await Promise.all([
      o.paginate(o.rest.pulls.listReviews, { ...page, pull_number: number }),
      o.paginate(o.rest.pulls.listReviewComments, { ...page, pull_number: number }),
    ]);
    return [...conversation, ...reviews, ...inline].map(commenter);
  });
}

/**
 * Who applied or removed each label on an issue, in order (`label-trust.ts`): the issue events
 * name the applier, and their relation to the repository comes from their collaborator
 * permission (the repository owner needs no lookup). An applier GitHub won't describe counts
 * as having no relation beyond the account itself: the trust check fails closed.
 */
export async function labelApplications(
  github: GithubService,
  projectId: string,
  number: number,
): Promise<GithubLabelApplication[]> {
  const { owner, repo } = github.githubRepo(projectId);
  const events = await github.client.run(async (o) =>
    o.paginate(o.rest.issues.listEvents, { owner, repo, issue_number: number, per_page: 100 }),
  );
  const applied = events.flatMap((e) => {
    if (e.event !== "labeled" && e.event !== "unlabeled") return [];
    if (!("label" in e)) return [];
    const name = e.label?.name;
    if (typeof name !== "string" || !name) return [];
    return [{ label: name, applied: e.event === "labeled", login: e.actor?.login ?? null }];
  });
  const logins = [...new Set(applied.flatMap((e) => (e.login ? [e.login] : [])))];
  const association = new Map<string, GithubAuthorAssociation>();
  for (const login of logins) {
    if (login.toLowerCase() === owner.toLowerCase()) {
      association.set(login, "owner");
      continue;
    }
    try {
      const permission = await github.client.run(
        async (o) =>
          (
            await o.rest.repos.getCollaboratorPermissionLevel({
              owner,
              repo,
              username: login,
            })
          ).data.permission,
      );
      association.set(
        login,
        permission === "admin"
          ? "owner"
          : permission === "write" || permission === "maintain"
            ? "collaborator"
            : "none",
      );
    } catch {
      association.set(login, "none");
    }
  }
  return applied.map((e) => ({
    label: e.label,
    applied: e.applied,
    login: e.login,
    association: association.get(e.login ?? "") ?? "none",
  }));
}

/** A conversation comment on an issue or pull request. */
export interface OwnerComment {
  /** The issue or pull request it is on. */
  number: number;
  author: string;
  at: string;
  url: string;
  body: string;
}

/**
 * The newest conversation comment on any of `numbers` written by a repository owner that
 * CodeDen didn't post (its comments carry a hidden marker), or null. A person's newer words
 * outrank a pull request's state: the merge gate blocks on them.
 */
export async function newestOwnerComment(
  github: GithubService,
  projectId: string,
  numbers: number[],
): Promise<OwnerComment | null> {
  const { owner, repo } = github.githubRepo(projectId);
  return github.client.run(async (o) => {
    let newest: OwnerComment | null = null;
    for (const number of new Set(numbers)) {
      const comments = await o.paginate(o.rest.issues.listComments, {
        owner,
        repo,
        issue_number: number,
        per_page: 100,
      });
      for (const c of comments) {
        if (authorAssociation(c.author_association) !== "owner") continue;
        if (isCodedenComment(c.body ?? "")) continue;
        const at = c.created_at;
        if (newest && Date.parse(at) <= Date.parse(newest.at)) continue;
        newest = {
          number,
          author: c.user?.login ?? "an owner",
          at,
          url: c.html_url,
          body: c.body ?? "",
        };
      }
    }
    return newest;
  });
}
