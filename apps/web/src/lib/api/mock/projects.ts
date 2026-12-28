import { type BackendStatus, isActiveSession, type Project } from "@codeden/contracts";
import type { CodeDenClient } from "../client";
import { ApiRequestError } from "../http";
import { defaultFactoryLimits } from "./fixtures/ops";
import { uid } from "./live";
import type { MockWorld } from "./world";

type MockProjectApi = Pick<
  CodeDenClient,
  | "createProject"
  | "updateProject"
  | "storage"
  | "measureStorage"
  | "cancelStorageMeasure"
  | "workspaceAction"
  | "moveWorkspaces"
  | "cleanupWorktrees"
  | "boxAccount"
  | "executionBackends"
  | "reorderProjects"
  | "refreshProject"
  | "disconnectGithub"
  | "archiveProject"
  | "deleteProjectFolder"
>;

const NOT_GITHUB =
  "Docker sandboxes need a GitHub project: each container clones the repository from GitHub";

const emptyStorageReport = () => ({
  rows: [],
  freeBytes: 0,
  databaseBytes: 0,
  branches: 0,
  checkpoints: 0,
  unknown: [],
  trashBytes: 0,
  artifactBytes: 0,
  usage: [],
});

/** `owner/repo` from a GitHub clone URL (`https://github.com/o/r(.git)`, `git@github.com:o/r`). */
function githubFrom(url: string): { owner: string; repo: string } | null {
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url.trim());
  return m?.[1] && m[2] ? { owner: m[1], repo: m[2] } : null;
}

/** `workspace/repo` from a Bitbucket clone URL (https or ssh `bitbucket.org`). */
function bitbucketFrom(url: string): { workspace: string; repo: string } | null {
  const m = /bitbucket\.org[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url.trim());
  return m?.[1] && m[2] ? { workspace: m[1], repo: m[2] } : null;
}

/** The mock machine has Docker; a local project still can't use it. */
function mockBackends(project?: Project): BackendStatus[] {
  const docker: BackendStatus = {
    backend: "docker",
    available: true,
    code: "ok",
    version: "29.6.1",
    reason: null,
    fix: null,
  };
  return [
    { backend: "local", available: true, code: "ok", version: null, reason: null, fix: null },
    project && project.kind !== "github"
      ? { ...docker, available: false, code: "unsupported_project", reason: NOT_GITHUB }
      : docker,
  ];
}

const later = <T>(value: T, ms: number): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** Projects in the mock: add, update (and pin), reorder. Mirrors the server's validation. */
export function mockProjectApi(world: MockWorld): MockProjectApi {
  const find = (id: string) => {
    const project = world.snapshot.projects.find((p) => p.id === id);
    if (!project) throw new ApiRequestError(404, "project_not_found", `No project ${id}`);
    return project;
  };

  return {
    async createProject(input) {
      const { source } = input;
      const path =
        source.type === "local"
          ? source.path
          : `C:\\Users\\leon\\Code\\${source.url
              .split("/")
              .at(-1)
              ?.replace(/\.git$/, "")}`;
      const name = input.name ?? path.split("\\").at(-1) ?? "project";
      const slug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .slice(0, 40) || "project";
      const now = new Date().toISOString();
      const last = Math.max(-1, ...world.snapshot.projects.map((p) => p.sortOrder));
      // Like the server: a clone from GitHub or Bitbucket is that forge's project (the URL
      // names the remote).
      const github = source.type === "clone" ? githubFrom(source.url) : null;
      const bitbucket = source.type === "clone" && !github ? bitbucketFrom(source.url) : null;
      const base: Project = {
        id: uid("p"),
        kind: "local",
        name,
        slug,
        path,
        isGitRepo: true,
        defaultBranch: "main",
        defaultProvider: null,
        defaultModel: null,
        defaultEffort: null,
        autonomy: null,
        autonomyMode: "assisted",
        visionPath: ".codeden/VISION.md",
        factoryLimits: defaultFactoryLimits,
        killSwitch: false,
        queueOnOverlap: false,
        blockTrainingModels: true,
        groupSharing: { skills: true, memory: true },
        timezone: null,
        agentCiEnv: true,
        execution: { backend: "local" },
        pinned: false,
        sortOrder: last + 1,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      const project: Project = github
        ? {
            ...base,
            kind: "github",
            github: {
              owner: github.owner,
              repo: github.repo,
              remoteUrl: `https://github.com/${github.owner}/${github.repo}.git`,
              defaultBranch: "main",
            },
          }
        : bitbucket
          ? {
              ...base,
              kind: "bitbucket",
              bitbucket: {
                workspace: bitbucket.workspace,
                repo: bitbucket.repo,
                remoteUrl: `https://bitbucket.org/${bitbucket.workspace}/${bitbucket.repo}.git`,
                defaultBranch: "main",
              },
            }
          : base;
      world.emitDomain({ type: "project.created", sessionId: null, payload: { project } });
      return later(
        {
          project,
          detected: {
            isGitRepo: true,
            gitRoot: path,
            remoteUrl: github
              ? `https://github.com/${github.owner}/${github.repo}.git`
              : bitbucket
                ? `https://bitbucket.org/${bitbucket.workspace}/${bitbucket.repo}.git`
                : null,
            github: github
              ? {
                  owner: github.owner,
                  repo: github.repo,
                  remoteUrl: `https://github.com/${github.owner}/${github.repo}.git`,
                  defaultBranch: "main",
                }
              : null,
            forge: github
              ? { kind: "github", owner: github.owner, repo: github.repo }
              : bitbucket
                ? { kind: "bitbucket", workspace: bitbucket.workspace, repo: bitbucket.repo }
                : null,
            bitbucket: bitbucket
              ? {
                  workspace: bitbucket.workspace,
                  repo: bitbucket.repo,
                  remoteUrl: `https://bitbucket.org/${bitbucket.workspace}/${bitbucket.repo}.git`,
                  defaultBranch: "main",
                }
              : null,
            gitlab: null,
            defaultBranch: "main",
            currentBranch: "main",
            packageManager: "pnpm" as const,
            suggestedSetupCommands: ["pnpm install"],
          },
        },
        400,
      );
    },

    async storage() {
      return emptyStorageReport();
    },
    async measureStorage() {
      return emptyStorageReport();
    },
    async cancelStorageMeasure() {
      return { cancelled: false };
    },
    async boxAccount() {
      throw new Error("Connect to your CodeDen server to manage accounts.");
    },
    async workspaceAction() {
      return { ok: false, message: "Unavailable in the demo" };
    },
    async moveWorkspaces() {
      return { ok: false, message: "Unavailable in the demo" };
    },
    async cleanupWorktrees() {
      return { results: [] };
    },
    async executionBackends({ projectId } = {}) {
      return later({ backends: mockBackends(projectId ? find(projectId) : undefined) }, 120);
    },

    async updateProject(id, patch) {
      if (patch.execution?.backend === "docker" && find(id).kind !== "github") {
        throw new ApiRequestError(400, "backend_unavailable", NOT_GITHUB);
      }
      const project = {
        ...find(id),
        ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
        updatedAt: new Date().toISOString(),
      } as Project;
      world.emitDomain({ type: "project.updated", sessionId: null, payload: { project } });
      return later(project, 80);
    },

    async reorderProjects(projectIds) {
      const active = world.snapshot.projects.map((p) => p.id);
      const unique = new Set(projectIds);
      if (
        unique.size !== projectIds.length ||
        unique.size !== active.length ||
        active.some((id) => !unique.has(id))
      ) {
        throw new ApiRequestError(
          400,
          "invalid_order",
          "The order must list every active project exactly once",
        );
      }
      world.emitDomain({ type: "projects.reordered", sessionId: null, payload: { projectIds } });
      return later(world.snapshot.projects, 80);
    },

    // The mock has no folders to look at: every check finds the project as it is.
    async refreshProject(id) {
      const project = find(id);
      const message =
        project.kind === "github"
          ? project.remoteWarning
            ? `This folder has no GitHub remote on origin any more; GitHub features still use ${project.github.owner}/${project.github.repo}`
            : `Connected to ${project.github.owner}/${project.github.repo}`
          : "Still no GitHub remote on origin";
      const outcome = project.remoteWarning ? "github_remote_missing" : "unchanged";
      return later({ project, outcome, changed: false, message, detected: null }, 300);
    },

    async disconnectGithub(id) {
      const current = find(id);
      if (current.kind !== "github") {
        throw new ApiRequestError(409, "not_a_github_project", `${current.name} is not on GitHub`);
      }
      const { github: _github, remoteWarning: _warning, ...rest } = current;
      const project: Project = { ...rest, kind: "local", updatedAt: new Date().toISOString() };
      world.emitDomain({ type: "project.updated", sessionId: null, payload: { project } });
      return later({ project }, 80);
    },

    async archiveProject(id) {
      const { id: projectId } = find(id);
      // As the server does: refused while a session of the project is working or about to.
      if (world.snapshot.sessions.some((s) => s.projectId === projectId && isActiveSession(s))) {
        throw new ApiRequestError(
          409,
          "project_has_active_sessions",
          "Sessions of this project are still working or waiting to start. Stop them first.",
        );
      }
      world.emitDomain({ type: "project.archived", sessionId: null, payload: { projectId } });
      return later(undefined, 80);
    },

    async deleteProjectFolder(id, confirmation) {
      const project = find(id);
      // The mock has no disk: these mirror the server's checks, then the folder is "gone".
      if (project.kind !== "local") {
        throw new ApiRequestError(
          409,
          "project_not_local",
          `${project.name} is a GitHub project. Disconnect GitHub first, or archive it.`,
        );
      }
      if (project.archivedAt) {
        throw new ApiRequestError(409, "project_archived", "This project is already archived.");
      }
      if (confirmation !== project.name) {
        throw new ApiRequestError(
          400,
          "delete_confirmation_mismatch",
          "Type the project name exactly to confirm deletion.",
        );
      }
      if (world.snapshot.sessions.some((s) => s.projectId === id && isActiveSession(s))) {
        throw new ApiRequestError(
          409,
          "project_has_active_sessions",
          "Sessions of this project are still working or waiting to start. Stop them first.",
        );
      }
      world.emitDomain({
        type: "project.folder_deleted",
        sessionId: null,
        payload: { projectId: id, path: project.path, outcome: "complete", remaining: 0 },
      });
      world.emitDomain({ type: "project.archived", sessionId: null, payload: { projectId: id } });
      return later(undefined, 80);
    },
  };
}
