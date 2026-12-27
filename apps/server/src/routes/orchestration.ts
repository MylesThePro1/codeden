import {
  AddProjectToGroupRequest,
  CreateProjectGroupRequest,
  CrossProjectChangeRequest,
  DecideGroupMemoryEntryRequest,
  ListConflictsQuery,
  ListNoticesQuery,
  PreviewCrossProjectChangeRequest,
  PreviewSendOnceRequest,
  ResolveConflictRequest,
  RoleMessageRequest,
  type RoleMessageResponse,
  type RoleSessionResponse,
  SendOnceRequest,
  SetIncomeGoalRequest,
  StageGroupMemoryRequest,
  StartFreshRoleRequest,
  type StartFreshRoleResponse,
  UpdateGroupMemoryEntryRequest,
  UpdateIncomeFigureRequest,
  UpdateProjectGroupRequest,
  UpdateSendOncePreviewRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/orchestration`: the orchestrator and PM chats (§8.1) and their "Start fresh", notices,
 * digests. Messages go through the same path as wakes, so every one carries a fresh status digest.
 */
export function orchestrationRoutes(s: AppServices) {
  const o = s.orchestration;
  const pmSession = (projectId: string): RoleSessionResponse => {
    s.projects.get(projectId);
    return { session: o.roles.find("pm", projectId) ?? null };
  };
  // "Start fresh" (§8.1): the person's action only; no MCP tool reaches it.
  const startFresh = async (
    role: "orchestrator" | "pm",
    projectId: string | null,
    sessionId: string,
  ): Promise<StartFreshRoleResponse> => {
    const { session, archived } = await o.roles.startFresh(role, projectId, sessionId);
    return { session, archivedSessionId: archived.id };
  };
  return (
    new Hono()
      .get("/orchestrator", (c) =>
        c.json<RoleSessionResponse>({ session: o.roles.find("orchestrator", null) ?? null }),
      )
      .post("/orchestrator", async (c) =>
        c.json<RoleSessionResponse>({ session: await o.roles.ensure("orchestrator", null) }),
      )
      .post("/orchestrator/messages", jsonBody(RoleMessageRequest), async (c) => {
        const { input, whenBusy, about, newProject = false } = c.req.valid("json");
        o.lookingAt({ projectId: about ?? null, isNew: newProject });
        const body: RoleMessageResponse = await o.sendToRole("orchestrator", null, input, whenBusy);
        return c.json(body);
      })
      .post("/orchestrator/start-fresh", jsonBody(StartFreshRoleRequest), async (c) =>
        c.json(await startFresh("orchestrator", null, c.req.valid("json").sessionId)),
      )
      .post("/orchestrator/preview-send-once", jsonBody(PreviewSendOnceRequest), async (c) => {
        const { text } = c.req.valid("json");
        return c.json(o.sendOnce.preview(text));
      })
      .patch(
        "/orchestrator/preview-send-once/:previewId",
        jsonBody(UpdateSendOncePreviewRequest),
        async (c) => {
          const { parts } = c.req.valid("json");
          return c.json(o.sendOnce.update(c.req.param("previewId"), parts));
        },
      )
      .post("/orchestrator/send-once", jsonBody(SendOnceRequest), async (c) => {
        const { previewId, parts } = c.req.valid("json");
        return c.json(await o.sendOnce.send(previewId, parts));
      })
      .get("/orchestrator/send-once", (c) => c.json(o.sendOnce.list()))
      .get("/orchestrator/send-once/:batchId", (c) =>
        c.json(o.sendOnce.batch(c.req.param("batchId"))),
      )
      // The income goal (#37): the owner's action only, like "Start fresh" above — no MCP tool
      // reaches it, so no agent can edit the goal or the figure. The figure is a value the
      // owner pastes from their source; no secret travels with these routes.
      .get("/orchestrator/income-goal", (c) => c.json(s.incomeGoal.status()))
      .put("/orchestrator/income-goal", jsonBody(SetIncomeGoalRequest), async (c) =>
        c.json(s.incomeGoal.setGoal(c.req.valid("json"))),
      )
      .post("/orchestrator/income-goal/figure", jsonBody(UpdateIncomeFigureRequest), async (c) =>
        c.json(s.incomeGoal.updateFigure(c.req.valid("json"))),
      )
      .delete("/orchestrator/income-goal/figure", (c) => c.json(s.incomeGoal.clearFigure()))
      .delete("/orchestrator/income-goal", (c) => c.json(s.incomeGoal.clearGoal()))
      // Project groups (#34): the owner's organisation only — see ProjectGroupsService.
      .get("/project-groups", (c) => c.json({ groups: o.groups.list() }))
      .post("/project-groups", jsonBody(CreateProjectGroupRequest), async (c) => {
        return c.json(o.groups.create(c.req.valid("json")), 201);
      })
      .get("/project-groups/:groupId", (c) => c.json(o.groups.get(c.req.param("groupId"))))
      .patch("/project-groups/:groupId", jsonBody(UpdateProjectGroupRequest), async (c) =>
        c.json(o.groups.update(c.req.param("groupId"), c.req.valid("json"))),
      )
      // Shared memory (#199): the owner's page lists every entry and reviews them; sessions
      // use the MCP tools, which apply the model data policy per entry.
      .get("/project-groups/:groupId/memory", (c) =>
        c.json({ entries: o.groups.listMemory(c.req.param("groupId")) }),
      )
      .post("/project-groups/:groupId/memory", jsonBody(StageGroupMemoryRequest), async (c) => {
        const { kind, text } = c.req.valid("json");
        return c.json(
          o.groups.stageMemory({
            projectId: null,
            sessionId: null,
            role: "user",
            groupId: c.req.param("groupId"),
            kind,
            text,
          }),
          201,
        );
      })
      .patch(
        "/project-groups/:groupId/memory/:entryId",
        jsonBody(UpdateGroupMemoryEntryRequest),
        async (c) =>
          c.json(
            o.groups.updateMemoryEntry(
              c.req.param("groupId"),
              c.req.param("entryId"),
              c.req.valid("json").text,
            ),
          ),
      )
      .post(
        "/project-groups/:groupId/memory/:entryId/decide",
        jsonBody(DecideGroupMemoryEntryRequest),
        async (c) =>
          c.json(
            o.groups.decideMemoryEntry(
              c.req.param("groupId"),
              c.req.param("entryId"),
              c.req.valid("json").decision,
            ),
          ),
      )
      .delete("/project-groups/:groupId/memory/:entryId", (c) =>
        c.json(o.groups.deleteMemoryEntry(c.req.param("groupId"), c.req.param("entryId"))),
      )
      .delete("/project-groups/:groupId", (c) =>
        c.json(o.groups.deleteGroup(c.req.param("groupId"))),
      )
      .post("/project-groups/:groupId/projects", jsonBody(AddProjectToGroupRequest), async (c) =>
        c.json(o.groups.addProject(c.req.param("groupId"), c.req.valid("json").projectId)),
      )
      .delete("/project-groups/:groupId/projects/:projectId", (c) =>
        c.json(o.groups.removeProject(c.req.param("groupId"), c.req.param("projectId"))),
      )
      .get("/project-groups/:groupId/status", (c) =>
        c.json(o.groups.status(c.req.param("groupId"))),
      )
      .post(
        "/project-groups/:groupId/cross-project-change/preview",
        jsonBody(PreviewCrossProjectChangeRequest),
        async (c) =>
          c.json(o.groups.previewCrossProject(c.req.param("groupId"), c.req.valid("json").brief)),
      )
      .post(
        "/project-groups/:groupId/cross-project-change",
        jsonBody(CrossProjectChangeRequest),
        async (c) => {
          const { previewId, parts } = c.req.valid("json");
          return c.json(await o.groups.sendCrossProject(c.req.param("groupId"), previewId, parts));
        },
      )
      .get("/projects/:projectId/pm", (c) => c.json(pmSession(c.req.param("projectId"))))
      .post("/projects/:projectId/pm", async (c) => {
        const projectId = c.req.param("projectId");
        s.projects.get(projectId);
        return c.json<RoleSessionResponse>({ session: await o.roles.ensure("pm", projectId) });
      })
      .post("/projects/:projectId/pm/messages", jsonBody(RoleMessageRequest), async (c) => {
        const projectId = c.req.param("projectId");
        s.projects.get(projectId);
        const { input, whenBusy } = c.req.valid("json");
        const body: RoleMessageResponse = await o.sendToRole("pm", projectId, input, whenBusy);
        return c.json(body);
      })
      .post("/projects/:projectId/pm/start-fresh", jsonBody(StartFreshRoleRequest), async (c) => {
        const projectId = c.req.param("projectId");
        s.projects.get(projectId);
        return c.json(await startFresh("pm", projectId, c.req.valid("json").sessionId));
      })
      .get("/projects/:projectId/status", (c) => c.json(o.projectStatus(c.req.param("projectId"))))
      .get("/overview", (c) => c.json(o.overview()))
      .get("/roles", (c) => c.json(o.roles.refs()))
      .get("/notices", queryOf(ListNoticesQuery), (c) =>
        c.json(o.notices.list(c.req.valid("query"))),
      )
  );
}

/** `/api/conflicts`: persisted conflicts (§8.4) and their wait/skip/join/force resolution. */
export function conflictRoutes(s: AppServices) {
  const conflicts = s.orchestration.conflicts;
  return new Hono()
    .get("/", queryOf(ListConflictsQuery), (c) => c.json(conflicts.list(c.req.valid("query"))))
    .get("/:id", (c) => c.json(conflicts.get(c.req.param("id"))))
    .post("/:id/resolve", jsonBody(ResolveConflictRequest), async (c) =>
      c.json(await conflicts.resolve(c.req.param("id"), c.req.valid("json"))),
    );
}
