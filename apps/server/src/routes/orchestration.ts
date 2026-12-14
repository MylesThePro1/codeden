import {
  ListConflictsQuery,
  ListNoticesQuery,
  PreviewSendOnceRequest,
  ResolveConflictRequest,
  RoleMessageRequest,
  type RoleMessageResponse,
  type RoleSessionResponse,
  SendOnceRequest,
  type SendOnceResult,
  StartFreshRoleRequest,
  type StartFreshRoleResponse,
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
  type PreviewPart = {
    projectId: string | null;
    projectName: string | null;
    text: string;
    title: string | null;
    assigned: boolean;
    reason: string | null;
  };
  const previews = new Map<
    string,
    { originalText: string; parts: PreviewPart[]; createdAt: string }
  >();
  return new Hono()
    .get("/orchestrator", (c) =>
      c.json<RoleSessionResponse>({ session: o.roles.find("orchestrator", null) ?? null }),
    )
    .post("/orchestrator", async (c) =>
      c.json<RoleSessionResponse>({ session: await o.roles.ensure("orchestrator", null) }),
    )
    .post("/orchestrator/messages", jsonBody(RoleMessageRequest), async (c) => {
      const { input, whenBusy } = c.req.valid("json");
      const body: RoleMessageResponse = await o.sendToRole("orchestrator", null, input, whenBusy);
      return c.json(body);
    })
    .post("/orchestrator/start-fresh", jsonBody(StartFreshRoleRequest), async (c) =>
      c.json(await startFresh("orchestrator", null, c.req.valid("json").sessionId)),
    )
    .post("/orchestrator/preview-send-once", jsonBody(PreviewSendOnceRequest), async (c) => {
      const { text } = c.req.valid("json");
      const projects = s.projects.list().filter((p) => !p.archivedAt);
      const chunks = text
        .split(/[\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parts: PreviewPart[] = [];
      for (const chunk of chunks.length ? chunks : [text]) {
        const lower = chunk.toLowerCase();
        const found = projects.find((p) => lower.includes(p.name.toLowerCase()));
        if (found) {
          parts.push({
            projectId: found.id,
            projectName: found.name,
            text: chunk,
            title: null,
            assigned: true,
            reason: null,
          });
        } else {
          parts.push({
            projectId: null,
            projectName: null,
            text: chunk,
            title: null,
            assigned: false,
            reason: "Could not assign to a project",
          });
        }
      }
      const id = `so_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const createdAt = new Date().toISOString();
      previews.set(id, { originalText: text, parts, createdAt });
      return c.json({ id, originalText: text, parts, createdAt });
    })
    .post("/orchestrator/send-once", jsonBody(SendOnceRequest), async (c) => {
      const { previewId, parts } = c.req.valid("json");
      const preview = previews.get(previewId);
      if (!preview) return c.json({ error: "Preview not found" }, 404);
      type Item = SendOnceResult["items"][number];
      const items: Item[] = [];
      const unassigned: SendOnceResult["unassigned"] = [];
      for (const p of parts) {
        if (!p.projectId) {
          unassigned.push({ text: p.text, reason: "No project assigned" });
          continue;
        }
        try {
          const result = await s.sessions.start({
            projectId: p.projectId,
            role: "agent",
            provider: "auto",
            startedBy: { kind: "orchestrator" },
            purpose: (p.title?.trim() || p.text.slice(0, 120).trim() || "Send once task").slice(
              0,
              300,
            ),
            input: { text: p.text, attachments: [] },
            workspace: {},
          });
          if (result.status === "started") {
            items.push({
              projectId: p.projectId,
              projectName: p.projectName ?? null,
              sessionId: result.sessionId,
              status: "started",
              link: `/sessions/${result.sessionId}`,
              error: null,
            });
          } else if (result.status === "conflict") {
            items.push({
              projectId: p.projectId,
              projectName: p.projectName ?? null,
              sessionId: null,
              status: "conflict",
              link: null,
              error: "Conflicting work in progress",
            });
          } else if (result.status === "skipped") {
            items.push({
              projectId: p.projectId,
              projectName: p.projectName ?? null,
              sessionId: null,
              status: "skipped",
              link: null,
              error: null,
            });
          } else {
            items.push({
              projectId: p.projectId,
              projectName: p.projectName ?? null,
              sessionId: null,
              status: "failed",
              link: null,
              error: "Unexpected start result",
            });
          }
        } catch (err) {
          items.push({
            projectId: p.projectId,
            projectName: p.projectName ?? null,
            sessionId: null,
            status: "failed",
            link: null,
            error: err instanceof Error ? err.message : "Failed to start session",
          });
        }
      }
      previews.delete(previewId);
      return c.json({ previewId, items, unassigned } satisfies SendOnceResult);
    })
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
