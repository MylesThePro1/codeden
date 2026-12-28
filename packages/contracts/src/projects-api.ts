import { z } from "zod";
import { ProjectDetection } from "./api";
import { Project } from "./entities/project";
import { DevServerConfig, ProjectCheck } from "./project-config";
import { ProjectTypeSuggestion } from "./project-type";

/**
 * Re-detecting a project's git checkout and GitHub remote (§9). A project's kind is first
 * decided when it is added; these shapes cover checking again later, so a folder that gains a
 * git checkout or a GitHub `origin` after it was added catches up.
 */

/**
 * What a re-detection found:
 * - `unchanged`: nothing new (the message says what is still missing, if anything).
 * - `git_detected`: the folder became a git checkout (`Project.isGitRepo`); its default branch
 *   is recorded so worktrees work. Still no GitHub remote.
 * - `git_missing`: a local project's folder isn't a git repository any more
 *   (`Project.isGitRepo` false): its new sessions run in the project folder.
 * - `github_connected`: a local project gained a GitHub `origin` and is now a `github`
 *   project, or a GitHub project's missing remote is back.
 * - `github_changed`: the GitHub remote moved (another owner or repository, or another URL).
 *   Another repository restarts the issue and PR sync from scratch.
 * - `github_remote_missing`: a GitHub project's folder has no GitHub `origin` any more. The
 *   project keeps its coordinates and carries a `remoteWarning`; nothing is downgraded.
 * - `bitbucket_connected` / `bitbucket_changed`: a Bitbucket `origin` was found (or moved).
 *   Bitbucket projects have no `remoteWarning` in this slice: losing the remote keeps the
 *   coordinates with an `unchanged` outcome and a message.
 * - `azure_connected` / `azure_changed`: an Azure DevOps `origin` was found (or moved). The
 *   project stays local (no Azure project kind yet, #265); the remote is surfaced read-only.
 * - `folder_missing`: the project folder is gone or unreadable; nothing was changed.
 */
export const ProjectRefreshOutcome = z.enum([
  "unchanged",
  "git_detected",
  "git_missing",
  "github_connected",
  /** A GitHub `origin` was found, and the project's local work moves there first (`GithubMove`). */
  "github_pending",
  "github_changed",
  "github_remote_missing",
  "bitbucket_connected",
  "bitbucket_changed",
  "azure_connected",
  "azure_changed",
  "folder_missing",
]);
export type ProjectRefreshOutcome = z.infer<typeof ProjectRefreshOutcome>;

/** `POST /api/projects/:id/refresh` response. */
export const RefreshProjectResponse = z.object({
  /** The project after the check (unchanged unless `changed`). */
  project: Project,
  outcome: ProjectRefreshOutcome,
  /** True when the check updated the project (a `project.updated` event was appended). */
  changed: z.boolean(),
  /** One line for the UI, e.g. "Connected to octo/app" or "Still no GitHub remote on origin". */
  message: z.string(),
  /** What was found in the folder; null when the folder is missing. */
  detected: ProjectDetection.nullable(),
});
export type RefreshProjectResponse = z.infer<typeof RefreshProjectResponse>;

/**
 * `POST /api/projects/:id/disconnect-github` response: the project, now `local`. Allowed only
 * when the folder has no GitHub `origin` (otherwise the next check would connect it again,
 * `409 github_remote_present`) and the project is not in a factory mode (`409 factory_mode`).
 * The synced issues and pull requests stay in the database.
 */
export const DisconnectGithubResponse = z.object({ project: Project });
export type DisconnectGithubResponse = z.infer<typeof DisconnectGithubResponse>;

/**
 * `GET /api/projects/:id/checks` response: the project's checks (§9 Project checks) as a new
 * session would freeze them now, read from `.codeden/project.json` in the project's own folder.
 * Empty when the file is missing, invalid or has none, so the UI offers "Keep going until
 * checks pass" only when there is something to run. `problems` says what is wrong with the file
 * (`parseProjectConfig`): invalid JSON, schema errors, unknown keys. Empty when it is fine or
 * missing.
 */
export const ProjectChecksResponse = z.object({
  checks: z.array(ProjectCheck),
  problems: z.array(z.string()).default([]),
  /**
   * A detected project type (§9, #103) worth scaffolding checks for, with its starter snippet:
   * offered only when the project has no checks yet and its file is valid or missing. Null
   * otherwise — projects with no markers never get a suggestion.
   */
  suggestion: ProjectTypeSuggestion.nullable().default(null),
});
export type ProjectChecksResponse = z.infer<typeof ProjectChecksResponse>;

/**
 * Confirmation for permanently deleting a registered project's on-disk folder
 * (`POST /api/projects/:id/delete-folder`). The server takes the path from the project row,
 * never from this request, and only a `local` project can be deleted. `confirmation` must be
 * the project's exact name; the UI asks for it (and an acknowledgement) after showing the
 * absolute path and what is lost.
 */
export const DeleteProjectFolderRequest = z.object({ confirmation: z.string().min(1) });
export type DeleteProjectFolderRequest = z.infer<typeof DeleteProjectFolderRequest>;

/**
 * `GET /api/projects/:id/dev-server`: the project's dev server and setup commands from
 * `.codeden/project.json` in its own folder, as a new session would freeze them, with what the
 * folder suggests when they are empty. `valid` is false when the file is not valid JSON or not
 * a valid config: the whole file is ignored until it is fixed, so the UI refuses to save over
 * it. `sha256` identifies the file as read (null when missing), for an optimistic save.
 */
export const ProjectDevServerResponse = z.object({
  devServer: DevServerConfig.nullable(),
  setup: z.array(z.string()),
  /** Detected from `package.json` scripts and the lockfile; only fills empty fields. */
  suggestion: z.object({
    command: z.string().nullable(),
    setup: z.array(z.string()),
  }),
  problems: z.array(z.string()).default([]),
  valid: z.boolean(),
  sha256: z.string().nullable(),
});
export type ProjectDevServerResponse = z.infer<typeof ProjectDevServerResponse>;

/**
 * `PUT /api/projects/:id/dev-server`: save the dev server and setup commands (null or an
 * empty list removes them; every other key of `.codeden/project.json` is kept). `expectedSha256`
 * is the `sha256` last read: a file changed since then is refused (`409 project_config_changed`)
 * rather than overwritten.
 */
export const UpdateProjectDevServerRequest = z.object({
  devServer: DevServerConfig.nullable(),
  setup: z.array(z.string().trim().min(1).max(2000)).max(32),
  expectedSha256: z.string().nullable(),
});
export type UpdateProjectDevServerRequest = z.infer<typeof UpdateProjectDevServerRequest>;
