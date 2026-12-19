import type { GithubAuthorAssociation, GithubLabelApplication } from "@codeden/contracts";
import type { GithubService } from "./github-service";
import { authorAssociation } from "./graphql";

/**
 * Who wrote on an issue, for the factory's trust checks and for the tracker port: on a
 * public repository anyone can comment or label, and builders and reviewers read what they
 * wrote (`factory/comment-trust.ts`, `factory/label-trust.ts`).
 */

/** What GitHub's comment and review listings say about their author. */
interface Authored {
  user?: { login: string } | null;
  author_association?: string | null;
}

const commenter = (c: Authored) => ({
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
): Promise<Array<ReturnType<typeof commenter>>> {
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
