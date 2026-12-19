import type { GithubService } from "../github/github-service";
import { authorAssociation } from "../github/graphql";
import { isCodedenComment } from "../github/issues";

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
