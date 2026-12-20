import {
  ApplyProjectTypeRequest,
  ArchivedSessionsQuery,
  CreateProjectRequest,
  checksOf,
  DeleteProjectFolderRequest,
  type ProjectChecksResponse,
  ProjectCommandsQuery,
  type ProjectDevServerResponse,
  ReorderProjectsRequest,
  type SessionFileList,
  type SlashCommandList,
  UpdateProjectDevServerRequest,
  UpdateProjectRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { badRequest, errorMessage } from "../services/errors";
import { listFolderFiles } from "../services/files/session-files";
import {
  prepareDevServerSave,
  readDevServerSettings,
} from "../services/projects/dev-server-settings";
import { inspectProjectConfig } from "../services/projects/project-config";
import { applyStarterSnippet, projectTypeSuggestion } from "../services/projects/project-type";
import { assertFreeModel } from "../services/providers/model-choice";
import { archivedSessionsPage } from "../services/sessions/archived";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/projects`: add from a folder or clone, list, reorder, update (and pin), archive, and
 * re-detect the folder's git checkout and GitHub remote (`refresh`, `disconnect-github`).
 * `sessions/archived` pages through the project's archived sessions (the snapshot carries only
 * the recent ones).
 * `commands` and `files` feed the composer's `/` and `@` menus in the New session draft, before
 * the session and its worktree exist: they read the project folder. `checks` lists the project's
 * checks a new session would freeze, for "Keep going until checks pass" (§9 Project checks).
 */
export function projectRoutes(s: AppServices) {
  return new Hono()
    .get("/", queryOf(z.object({ archived: z.enum(["true", "false"]).optional() })), (c) =>
      c.json(s.projects.list({ includeArchived: c.req.valid("query").archived === "true" })),
    )
    .post("/", jsonBody(CreateProjectRequest), async (c) =>
      c.json(await s.projects.create(c.req.valid("json")), 201),
    )
    .put("/order", jsonBody(ReorderProjectsRequest), (c) =>
      c.json({ projects: s.projects.reorder(c.req.valid("json").projectIds) }),
    )
    .get("/:id", (c) => c.json(s.projects.get(c.req.param("id"))))
    .patch("/:id", jsonBody(UpdateProjectRequest), async (c) => {
      const patch = c.req.valid("json");
      // Docker must be there to switch a project to it (checked now, not cached).
      if (patch.execution) {
        await s.sandboxes.assertUsable(s.projects.get(c.req.param("id")), patch.execution.backend);
      }
      // A saved default is what its new sessions run: refuse one that isn't a free model (the
      // owner's free-models-only directive), naming the free ones instead.
      if (patch.defaultProvider !== undefined || patch.defaultModel !== undefined) {
        const current = s.projects.get(c.req.param("id"));
        const provider =
          patch.defaultProvider !== undefined ? patch.defaultProvider : current.defaultProvider;
        const model = patch.defaultModel !== undefined ? patch.defaultModel : current.defaultModel;
        const providers = s.runner.providers();
        if (provider && providers.length > 0) {
          try {
            assertFreeModel(providers, { provider, model: model ?? null }, "Project default model");
          } catch (error) {
            throw badRequest(errorMessage(error), "model_not_free");
          }
        }
      }
      return c.json(s.projects.update(c.req.param("id"), patch));
    })
    .get("/:id/commands", queryOf(ProjectCommandsQuery), (c) =>
      c.json<SlashCommandList>(
        s.agentConfig.projectSlashCommands(c.req.param("id"), c.req.valid("query").provider),
      ),
    )
    .get("/:id/sessions/archived", queryOf(ArchivedSessionsQuery), (c) => {
      const project = s.projects.get(c.req.param("id"));
      return c.json(archivedSessionsPage(s.db, project.id, c.req.valid("query")));
    })
    .get("/:id/files", (c) =>
      c.json<SessionFileList>(
        listFolderFiles(s.projects.get(c.req.param("id")).path, s.paths.home),
      ),
    )
    .get("/:id/checks", (c) => {
      const path = s.projects.get(c.req.param("id")).path;
      const { config, problems } = inspectProjectConfig(path);
      return c.json<ProjectChecksResponse>({
        checks: checksOf(config),
        problems,
        suggestion: projectTypeSuggestion(path),
      });
    })
    .post("/:id/project-type/apply", jsonBody(ApplyProjectTypeRequest), (c) => {
      const { snippet, replaceChecks } = c.req.valid("json");
      const path = s.projects.get(c.req.param("id")).path;
      const config = applyStarterSnippet(path, snippet, { replaceChecks });
      return c.json<ProjectChecksResponse>({
        checks: checksOf(config),
        problems: inspectProjectConfig(path).problems,
        suggestion: projectTypeSuggestion(path),
      });
    })
    .get("/:id/dev-server", (c) => {
      const project = s.projects.get(c.req.param("id"));
      return c.json<ProjectDevServerResponse>(readDevServerSettings(project.path));
    })
    .put("/:id/dev-server", jsonBody(UpdateProjectDevServerRequest), (c) => {
      const id = c.req.param("id");
      const project = s.projects.get(id);
      const request = c.req.valid("json");
      const { content } = prepareDevServerSave(project.path, request);
      // The config writer keeps a backup and re-checks the hash before replacing the file.
      s.configFiles.write({
        root: "project",
        projectId: id,
        path: ".codeden/project.json",
        content,
        expectedSha256: request.expectedSha256,
      });
      return c.json<ProjectDevServerResponse>(readDevServerSettings(project.path));
    })
    .post("/:id/refresh", async (c) => c.json(await s.redetector.refresh(c.req.param("id"))))
    .post("/:id/disconnect-github", async (c) =>
      c.json(await s.projects.disconnectGithub(c.req.param("id"))),
    )
    .post("/:id/delete-folder", jsonBody(DeleteProjectFolderRequest), (c) => {
      s.projects.deleteFolder(c.req.param("id"), c.req.valid("json").confirmation, s.paths.home);
      return c.json({ ok: true as const });
    })
    .delete("/:id", (c) => {
      s.projects.archive(c.req.param("id"));
      return c.json({ ok: true as const });
    });
}
