import { parse } from "yaml";
import type { GithubService } from "../github/github-service";
import type { FactoryPr } from "./github-port";

export type CiExpectation = "required" | "configured" | "absent" | "unknown";

/** Only rule out a workflow when we can prove it cannot run for this PR.
 * Complex branch/path expressions may need a check, so err on the side of waiting. */
export function triggersCi(source: string, base: string, head: string): boolean {
  const events: unknown = parse(source, { maxAliasCount: 10 })?.on;
  if (!events) throw new Error("Missing workflow events");
  const triggers = ["pull_request", "pull_request_target", "push"];
  if (typeof events === "string") return triggers.includes(events);
  if (Array.isArray(events)) return events.some((e) => triggers.includes(e));
  if (typeof events !== "object") throw new Error("Invalid workflow events");
  return triggers.some((name) => {
    if (!Object.hasOwn(events, name)) return false;
    const filters = (events as Record<string, Record<string, unknown> | null>)[name];
    if (!filters) return true;
    const branch = name === "push" ? head : base;
    const include = filters.branches;
    const exclude = filters["branches-ignore"];
    if (name === "push" && !include && !exclude && (filters.tags || filters["tags-ignore"]))
      return false;
    if (Array.isArray(exclude) && exclude.includes(branch)) return false;
    if (
      Array.isArray(include) &&
      include.every((v) => typeof v === "string" && /^[a-zA-Z0-9_./-]+$/.test(v))
    )
      return include.includes(branch);
    return true;
  });
}

/** Read-only repository metadata, never the admin-only Actions permissions endpoint.
 * A denied/incomplete read cannot authorize skipping CI. */
export async function ciExpectation(
  github: GithubService,
  projectId: string,
  pr: FactoryPr,
): Promise<CiExpectation> {
  const { owner, repo, defaultBranch } = github.githubRepo(projectId);
  const branch = pr.baseBranch ?? defaultBranch;
  return github.client.run(async (o) => {
    const { data: base } = await o.rest.repos.getBranch({ owner, repo, branch });
    if (base.protection?.required_status_checks?.contexts?.length) return "required" as const;
    if (base.protected) {
      const { data: rules, headers } = await o.request(
        "GET /repos/{owner}/{repo}/rules/branches/{branch}",
        { owner, repo, branch, per_page: 100 },
      );
      if (
        rules.some((r) => ["required_status_checks", "workflows", "code_scanning"].includes(r.type))
      )
        return "required" as const;
      if (headers.link?.includes('rel="next"')) return "unknown" as const;
    }
    if (pr.mergeState === "blocked" || pr.mergeState === "unstable" || pr.checks === "pending")
      return "unknown" as const;
    if (pr.files.some((f) => f.startsWith(".github/workflows/"))) return "configured" as const;
    const listing = await o.rest.actions
      .listRepoWorkflows({ owner, repo, per_page: 100 })
      .catch(() => null);
    if (!listing) {
      // A fine-grained token may read contents but not Actions. A complete
      // tree with no workflow directory is still conclusive on a new repo.
      const tree = await o.rest.git.getTree({ owner, repo, tree_sha: base.commit.commit.tree.sha });
      if (tree.data.truncated) return "unknown" as const;
      const github = tree.data.tree.find((t) => t.path === ".github");
      if (!github) return "absent" as const;
      if (!github.sha || github.type !== "tree") return "unknown" as const;
      const folder = await o.rest.git.getTree({ owner, repo, tree_sha: github.sha });
      return folder.data.truncated || folder.data.tree.some((t) => t.path === "workflows")
        ? ("unknown" as const)
        : ("absent" as const);
    }
    const { data } = listing;
    if (data.total_count > data.workflows.length) return "unknown" as const;
    const active = data.workflows.filter((w) => w.state === "active");
    if (active.length > 12) return "unknown" as const;
    for (const w of active) {
      const { data: file } = await o.rest.repos.getContent({
        owner,
        repo,
        path: w.path,
        ref: base.commit.sha,
      });
      if (!("content" in file) || file.encoding !== "base64") return "unknown" as const;
      if (triggersCi(Buffer.from(file.content, "base64").toString(), branch, pr.headBranch))
        return "configured" as const;
    }
    return "absent" as const;
  });
}
