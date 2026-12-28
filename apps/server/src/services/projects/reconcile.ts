import { isDeepStrictEqual } from "node:util";
import {
  type AzureDevOpsRepo,
  type BitbucketRepo,
  forgeOf,
  type GitHubRepo,
  type Project,
  type ProjectDetection,
  type ProjectRefreshOutcome,
} from "@codeden/contracts";

/** The result of applying a fresh detection to a stored project. */
export interface Reconciled {
  /** The project to keep: the input object itself unless `changed`. */
  project: Project;
  changed: boolean;
  outcome: ProjectRefreshOutcome;
  /** One line for the UI. */
  message: string;
}

/** Facts about the folder that `ProjectDetection` does not carry. */
export interface ReconcileFacts {
  now: string;
  /** `.git` exists in the folder, so a failed detection means git failed, not "no checkout". */
  gitDirPresent: boolean;
  /** The detected git root is the project folder itself (not a parent checkout). */
  ownCheckout: boolean;
  /** Work items or changes are kept here, which move to GitHub first (`local-work/move.ts`). */
  hasLocalWork: boolean;
}

const label = (r: Pick<GitHubRepo, "owner" | "repo">) => `${r.owner}/${r.repo}`;
const bbLabel = (r: Pick<BitbucketRepo, "workspace" | "repo">) => `${r.workspace}/${r.repo}`;

/** Same GitHub repository; GitHub owner and repository names are case-insensitive. */
export function sameGithubRepo(
  a: Pick<GitHubRepo, "owner" | "repo">,
  b: Pick<GitHubRepo, "owner" | "repo">,
): boolean {
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

/** Same Bitbucket repository; workspace and repository slugs are case-insensitive. */
export function sameBitbucketRepo(
  a: Pick<BitbucketRepo, "workspace" | "repo">,
  b: Pick<BitbucketRepo, "workspace" | "repo">,
): boolean {
  return (
    a.workspace.toLowerCase() === b.workspace.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

/** Same Azure DevOps repository; organization/project/repo compared case-insensitively. */
export function sameAzureRepo(
  a: Pick<AzureDevOpsRepo, "organization" | "project" | "repo">,
  b: Pick<AzureDevOpsRepo, "organization" | "project" | "repo">,
): boolean {
  return (
    a.organization.toLowerCase() === b.organization.toLowerCase() &&
    a.project.toLowerCase() === b.project.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

const azureLabel = (r: Pick<AzureDevOpsRepo, "organization" | "project" | "repo">) =>
  `${r.organization}/${r.project}/${r.repo}`;

const keeping =
  (project: Project) =>
  (outcome: ProjectRefreshOutcome, message: string): Reconciled => ({
    project,
    changed: false,
    outcome,
    message,
  });

/**
 * Apply what re-detecting a project's folder found (§9). Pure: the caller appends the event.
 *
 * - local → GitHub: a GitHub `origin` upgrades the project to `kind: "github"`, at once or, with
 *   local work in it, once that moved there (`pendingGithub`).
 * - not a git checkout → checkout: the default branch is recorded, so worktrees work.
 * - another GitHub repository (or URL) on `origin`: the coordinates follow it.
 * - a GitHub project without a GitHub `origin`: never downgraded; a `remoteWarning` is set and
 *   the user decides (restore the remote, or disconnect GitHub).
 * - `isGitRepo` follows the folder, so its new sessions get worktrees or run in place. A `.git`
 *   that git couldn't read changes nothing.
 */
export function reconcileProject(
  project: Project,
  detected: ProjectDetection,
  facts: ReconcileFacts,
): Reconciled {
  const keep = keeping(project);
  if (!detected.isGitRepo && facts.gitDirPresent) {
    return keep(
      "unchanged",
      `Couldn't read the git checkout in ${project.path}; is git installed?`,
    );
  }
  if (detected.isGitRepo && !facts.ownCheckout) {
    return keep(
      "unchanged",
      `This folder is inside the git checkout at ${detected.gitRoot}; add that folder as a project to use its remote`,
    );
  }
  const result = reconcileRemote(project, detected, facts);
  const isGitRepo = detected.isGitRepo;
  if (result.project.isGitRepo === isGitRepo) return result;
  if (result.changed) return { ...result, project: { ...result.project, isGitRepo } };
  return {
    project: { ...project, isGitRepo, updatedAt: facts.now },
    changed: true,
    outcome: isGitRepo ? "git_detected" : "git_missing",
    message: isGitRepo
      ? "Found a git repository: new sessions get their own worktree"
      : "Not a git repository: sessions run in the project folder",
  };
}

/** The kind, GitHub coordinates and default branch, from a detection of the project's own folder. */
function reconcileRemote(
  project: Project,
  detected: ProjectDetection,
  facts: ReconcileFacts,
): Reconciled {
  const keep = keeping(project);
  const update = (next: Project, outcome: ProjectRefreshOutcome, message: string): Reconciled => ({
    project: { ...next, updatedAt: facts.now },
    changed: true,
    outcome,
    message,
  });

  const gh = detected.github;
  const gt = detected.gitea ?? null;
  if (project.kind === "github") {
    const { remoteWarning, ...current } = project;
    const forge = forgeOf(project.github);
    const found = forge === "gitea" ? gt : gh;
    const where = forge === "gitea" ? "Gitea/Forgejo" : "GitHub";
    if (!found) {
      const remoteUrl = detected.isGitRepo ? detected.remoteUrl : null;
      const message = remoteUrl
        ? `origin now points to ${remoteUrl}, not ${where}; ${where} features still use ${label(project.github)}`
        : `This folder has no ${where} remote on origin any more; ${where} features still use ${label(project.github)}`;
      if (remoteWarning && remoteWarning.remoteUrl === remoteUrl) {
        return keep("github_remote_missing", message);
      }
      return update(
        {
          ...project,
          remoteWarning: { code: "github_remote_missing", remoteUrl, detectedAt: facts.now },
        },
        "github_remote_missing",
        message,
      );
    }
    if (!sameGithubRepo(project.github, found)) {
      return update(
        { ...current, github: found },
        "github_changed",
        `Now connected to ${label(found)} (was ${label(project.github)})`,
      );
    }
    if (project.github.remoteUrl !== found.remoteUrl) {
      // Same repository, new URL (https ↔ ssh, a rename's new casing): keep the default branch.
      const github = {
        ...project.github,
        owner: found.owner,
        repo: found.repo,
        remoteUrl: found.remoteUrl,
        ...(found.forge ? { forge: found.forge } : {}),
        ...(found.serverUrl ? { serverUrl: found.serverUrl } : {}),
      };
      return update(
        { ...current, github },
        "github_changed",
        `Updated the remote of ${label(found)} to ${found.remoteUrl}`,
      );
    }
    if (remoteWarning) {
      return update(current, "github_connected", `Connected to ${label(project.github)} again`);
    }
    return keep("unchanged", `Connected to ${label(project.github)}`);
  }

  const bb = detected.bitbucket;
  if (project.kind === "bitbucket") {
    if (!bb) {
      const remoteUrl = detected.isGitRepo ? detected.remoteUrl : null;
      return keep(
        "unchanged",
        remoteUrl
          ? `origin now points to ${remoteUrl}, not Bitbucket; Bitbucket features still use ${bbLabel(project.bitbucket)}`
          : `This folder has no Bitbucket remote on origin any more; Bitbucket features still use ${bbLabel(project.bitbucket)}`,
      );
    }
    if (!sameBitbucketRepo(project.bitbucket, bb)) {
      return update(
        { ...project, bitbucket: bb },
        "bitbucket_changed",
        `Now connected to ${bbLabel(bb)} (was ${bbLabel(project.bitbucket)})`,
      );
    }
    if (project.bitbucket.remoteUrl !== bb.remoteUrl) {
      return update(
        { ...project, bitbucket: { ...project.bitbucket, ...bb } },
        "bitbucket_changed",
        `Updated the remote of ${bbLabel(bb)} to ${bb.remoteUrl}`,
      );
    }
    return keep("unchanged", `Connected to ${bbLabel(project.bitbucket)}`);
  }

  if (gh && facts.hasLocalWork) {
    const message = `Its work moves to ${label(gh)}: what is in progress finishes here first`;
    if (project.pendingGithub && isDeepStrictEqual(project.pendingGithub, gh)) {
      return keep("github_pending", message);
    }
    return update({ ...project, pendingGithub: gh }, "github_pending", message);
  }
  const { pendingGithub, azureDevOps: _azure, ...local } = project;
  const suggested = gh ?? gt;
  if (suggested) {
    return update(
      {
        ...local,
        kind: "github",
        github: suggested,
        defaultBranch: project.defaultBranch ?? suggested.defaultBranch,
      },
      "github_connected",
      `Connected to ${label(suggested)}`,
    );
  }
  if (bb) {
    return update(
      {
        ...local,
        kind: "bitbucket",
        bitbucket: bb,
        defaultBranch: project.defaultBranch ?? bb.defaultBranch,
      },
      "bitbucket_connected",
      `Connected to ${bbLabel(bb)}`,
    );
  }
  const az = detected.forge?.kind === "azure_devops" ? detected.forge : null;
  if (az) {
    // Azure DevOps has no project kind yet (#265); keep the project local and surface the
    // remote read-only so synced items can be shown.
    const { pendingGithub: _pending, ...rest } = project;
    if (project.azureDevOps && sameAzureRepo(project.azureDevOps, az)) {
      if (project.azureDevOps.remoteUrl !== az.remoteUrl || project.pendingGithub) {
        return update(
          { ...rest, azureDevOps: az },
          "azure_changed",
          `Updated the Azure DevOps remote of ${azureLabel(az)} to ${az.remoteUrl}`,
        );
      }
      return keep("unchanged", `Connected to Azure DevOps ${azureLabel(az)} (read-only)`);
    }
    return update(
      { ...rest, azureDevOps: az },
      "azure_connected",
      `Connected to Azure DevOps ${azureLabel(az)} (read-only)`,
    );
  }
  if (project.azureDevOps) {
    // Azure remote is gone; clear the stale record.
    const { azureDevOps: _gone, ...rest } = project;
    return update(
      rest as Project,
      "azure_changed",
      detected.remoteUrl
        ? `origin now points to ${detected.remoteUrl}, not Azure DevOps; Azure DevOps features no longer apply`
        : "This folder has no Azure DevOps remote on origin any more",
    );
  }
  if (pendingGithub) {
    return update(local, "unchanged", "The GitHub remote is gone again: its work stays here");
  }
  if (!detected.isGitRepo) {
    return keep("unchanged", "Not a git repository yet, so there is no GitHub or Bitbucket remote");
  }
  const elsewhere = detected.remoteUrl
    ? ` (origin is ${detected.remoteUrl}, not GitHub or Bitbucket)`
    : "";
  if (project.defaultBranch === null && detected.defaultBranch) {
    return update(
      { ...project, defaultBranch: detected.defaultBranch },
      "git_detected",
      `Found a git repository on ${detected.defaultBranch}; still no forge remote on origin${elsewhere}`,
    );
  }
  return keep("unchanged", `Still no forge remote on origin${elsewhere}`);
}
