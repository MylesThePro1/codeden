import { z } from "zod";
import { BitbucketRepo } from "../bitbucket";
import { AutonomyLevel, Id, ModelSpeed, ProviderId, ReasoningEffort, Timestamp } from "../common";
import { ProjectExecution } from "../execution";
import { AutonomyMode, DEFAULT_VISION_PATH, FactoryLimits, isFactoryMode } from "../factory";
import { AzureDevOpsRepo } from "../forges";
import { ProjectGroupSharing } from "../group-sharing";

/**
 * Something re-detecting a project's folder found that CodeDen does not apply on its own (§9).
 * `github_remote_missing`: a forge project's folder no longer has its forge's `origin` (removed,
 * pointing at another host, or no git checkout at all). The project keeps its coordinates until
 * the user restores the remote or disconnects the forge.
 */
export const ProjectRemoteWarning = z.object({
  code: z.literal("github_remote_missing"),
  /** What `origin` points at now, credentials removed; null when there is no `origin`. */
  remoteUrl: z.string().nullable(),
  detectedAt: Timestamp,
});
export type ProjectRemoteWarning = z.infer<typeof ProjectRemoteWarning>;

const projectBase = {
  id: Id,
  name: z.string().min(1),
  /** Short, filesystem-safe name used in worktree paths (`wt/<slug>/...`). */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  /** Absolute path of the main checkout. */
  path: z.string().min(1),
  /**
   * The project folder is a git repository (§9). Detected when the project is added and on every
   * re-detection (server start, after turns in local-only projects, on demand). A folder that
   * isn't one has no worktrees: its sessions run in the folder itself, and a worktree asked for
   * is refused when the session is created (`not_a_repo`). Defaults to true so events written
   * before it existed still parse; the next server start detects it again, and a session start in
   * a project that check hasn't reached yet waits for its check of the folder.
   */
  isGitRepo: z.boolean().default(true),
  defaultBranch: z.string().nullable(),
  /** Overrides the global default provider for new agent sessions. */
  defaultProvider: ProviderId.nullable(),
  /**
   * The model new sessions in this project start on when they run on `defaultProvider` (a
   * provider's model id, custom ids included). Null: Settings > Providers > Agent sessions, else
   * the provider's own default. Cleared when `defaultProvider` changes without a new model. Read by
   * the New session draft; PM, factory and automation starts keep their own rules. Defaults to
   * null so events written before it existed still parse.
   */
  defaultModel: z.string().nullable().default(null),
  /** The reasoning effort that goes with `defaultModel`; null: the model's default. */
  defaultEffort: ReasoningEffort.nullable().default(null),
  /** Optional speed on the selected provider and model. */
  defaultSpeed: ModelSpeed.nullable().optional(),
  /** Overrides the global default per-session autonomy level (§11.2). */
  autonomy: AutonomyLevel.nullable(),
  /** Project autonomy mode (§10.1). */
  autonomyMode: AutonomyMode.default("assisted"),
  /**
   * Vision file, relative to the repo root; a vision is required for the software and dark
   * factory. When this file is missing, a `VISION.md` at the project root is used instead
   * (`ROOT_VISION_FILE`).
   */
  visionPath: z.string().min(1).default(DEFAULT_VISION_PATH),
  factoryLimits: FactoryLimits.prefault({}),
  /** Stops this project's factory loop and all its sessions. */
  killSwitch: z.boolean().default(false),
  /**
   * Queue a session whose issue or scope paths overlap a live session's path claims instead of
   * starting it with a warning. Defaults to false so events written before it existed parse and
   * path overlap stays advisory unless a project opts in.
   */
  queueOnOverlap: z.boolean().default(false),
  /** IANA timezone for cron automations; machine timezone when null. */
  timezone: z.string().nullable(),
  /**
   * Agent sessions in this project run with `CI=true` (§4.2), so no command waits on a prompt
   * nothing can answer. Tools that read `CI` then behave as in CI (frozen lockfiles, Playwright
   * not reusing a running dev server, builds failing on warnings), so a project can turn it off:
   * the runner then adds no `CI` to its agents' environment. Defaults to true so events written
   * before the setting existed still parse.
   */
  agentCiEnv: z.boolean().default(true),
  /**
   * Block models known to may train on what they are sent (#10). On by default: repository
   * visibility is not stored, so this fails closed — every project is treated as private until
   * its owner turns it off (a public project's owner would). Turning it off is also the #81
   * opt-in "Allow open/free models on private projects" for this project. Defaults to true so
   * events and rows written before it existed still parse.
   */
  blockTrainingModels: z.boolean().default(true),
  /**
   * Whether this project takes part in its project groups' shared skills and memory (opt-out per
   * store, both on by default). A group opts in first (`ProjectGroup.sharing`); this only lets a
   * project decline without leaving the group. It never overrides the model data policy above:
   * shared content from another project is still withheld from a may-train model when that
   * project blocks may-train models. Defaults on so events written before it existed parse.
   */
  groupSharing: ProjectGroupSharing,
  /**
   * Where the project's new agent sessions run (`docs/remote-runners.md` §5): `local` worktrees
   * (the default) or, experimentally, a Docker container per session. Only GitHub projects can
   * use `docker`. Defaults to `local` so events written before the setting existed still parse.
   */
  execution: ProjectExecution.prefault({}),
  /**
   * Pinned projects are listed above the rest (§13). Defaults to false so events written
   * before pinning existed still parse.
   */
  pinned: z.boolean().default(false),
  /**
   * Manual position in the project list, lowest first (§13). Only the relative order within
   * the pinned and unpinned groups matters; ties fall back to the name. Set by
   * `projects.reordered`; archived projects keep theirs.
   */
  sortOrder: z.int().nonnegative().default(0),
  /**
   * Set when re-detection found the folder's git remote out of step with the project (see
   * `ProjectRemoteWarning`); absent when all is well. Cleared by the next detection that finds
   * the GitHub remote again, or by disconnecting GitHub.
   */
  remoteWarning: ProjectRemoteWarning.optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  archivedAt: Timestamp.nullable(),
};

/**
 * The repository host behind a `github` project (§9 Forges): `github` (github.com) or `gitea`
 * (a Gitea or Forgejo server, reached with the user's Gitea CLI login or a keychain token).
 * Only the user picks it, when the project is added or in its settings; nothing an agent, a PM
 * or issue text does can change it.
 */
export const Forge = z.enum(["github", "gitea"]);
export type Forge = z.infer<typeof Forge>;

/**
 * Repository coordinates for a `github` project. The name is historical: a Gitea project uses
 * the same shape (and the same issue and PR projections) with `forge: "gitea"`.
 */
export const GitHubRepo = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  remoteUrl: z.string().min(1),
  defaultBranch: z.string().min(1),
  /**
   * Which host serves the repository; absent means GitHub. Left out for GitHub, so GitHub
   * projects and events written before forges existed look exactly as before.
   */
  forge: Forge.optional(),
  /**
   * Web root of the Gitea server (`https://git.example.com`, or with a sub-path such as
   * `https://example.com/git`); the API is under `<serverUrl>/api/v1`. Absent for GitHub.
   */
  serverUrl: z.url({ protocol: /^https?$/ }).optional(),
});
export type GitHubRepo = z.infer<typeof GitHubRepo>;

/** The forge of a repository: `gitea` only when it says so. */
export function forgeOf(repo: Pick<GitHubRepo, "forge">): Forge {
  return repo.forge ?? "github";
}

/**
 * A project. `github` projects get the full issue/PR/evidence flow, on GitHub itself or on a
 * Gitea server (`forgeOf`); `bitbucket` projects get the same read-only issue/PR/checks
 * projections from Bitbucket Cloud (writes and the factory stay GitHub-only in this slice);
 * `local` projects (no forge remote) get sessions, worktrees, checkpoints, diffs and automations,
 * and in a factory mode their work items and changes are kept in CodeDen (`tracksWork`, §9 Local
 * projects). The kind is detected when the project is added and again later (on server start,
 * after agent turns in local projects, on demand): a folder that gains a forge `origin` becomes
 * that forge's project. One with local work in it moves to GitHub once that work moved: until then
 * it stays `local`, with the repository it moves to as `pendingGithub`. Losing the remote never
 * downgrades a project on its own.
 */
export const Project = z.discriminatedUnion("kind", [
  z.object({ ...projectBase, kind: z.literal("github"), github: GitHubRepo }),
  z.object({ ...projectBase, kind: z.literal("bitbucket"), bitbucket: BitbucketRepo }),
  z.object({
    ...projectBase,
    kind: z.literal("local"),
    /** The GitHub repository found on `origin`, which its local work moves to (`GithubMove`). */
    pendingGithub: GitHubRepo.optional(),
    /**
     * The Azure DevOps repository found on `origin` (read-only). The project stays `local` until
     * the tracker/forge seam makes it a first-class kind (#265/#720); synced items are surfaced
     * read-only in the meantime.
     */
    azureDevOps: AzureDevOpsRepo.optional(),
  }),
]);
export type Project = z.infer<typeof Project>;
export type ProjectKind = Project["kind"];

/**
 * Whether a project's repository is on GitHub itself (not a Gitea server): what GitHub-only
 * features need (Docker sandboxes clone from GitHub, the evidence branch, the factory).
 */
export function onGithub(project: Project): boolean {
  return project.kind === "github" && forgeOf(project.github) === "github";
}

/** Whether the project's work would be kept on this computer: git, and no GitHub repository. */
export function isLocalGitProject(p: Pick<Project, "kind" | "isGitRepo">): boolean {
  return p.kind === "local" && p.isGitRepo;
}

/**
 * Whether the project has work items and changes agents may write: one on GitHub itself always, a
 * local one while it is a factory. Gitea and Bitbucket projects are read-only here.
 */
export function tracksWork(p: Project): boolean {
  return onGithub(p) || (isLocalGitProject(p) && isFactoryMode(p.autonomyMode));
}

type Orderable = Pick<Project, "id" | "name" | "pinned" | "sortOrder">;

/**
 * The canonical project order (§13): pinned first, then `sortOrder`, then name, then id.
 * The server lists projects in this order and the UI keeps it when applying live events.
 */
export function compareProjects(a: Orderable, b: Orderable): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A sorted copy of `projects` in the canonical order. */
export function sortProjects<T extends Orderable>(projects: readonly T[]): T[] {
  return [...projects].sort(compareProjects);
}
