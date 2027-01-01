import {
  type ActivitySummary,
  CODEDEN_VERSION,
  type HealthResponse,
  type InboxItem,
  type Session,
  SessionSnapshotQuery,
  type SettingsPatch,
  type Snapshot,
  summarizeActivity,
} from "@codeden/contracts";
import { eq, inArray } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { rowToAutomation } from "../db/rows";
import { automations, inboxItems, sessions } from "../db/schema";
import type { RemoteAgentStore } from "../remote/store";
import { isRemoteRequest } from "../security";
import type { AppServices } from "../services/container";
import { badRequest, errorMessage, forbidden } from "../services/errors";
import {
  assertFreeModel,
  resolveFreeModelList,
  withCustomModels,
} from "../services/providers/model-choice";
import { projectEffectiveProviders } from "../services/providers/project-models";
import { archivedSessionCounts, snapshotSessions } from "../services/sessions/archived";
import { sessionSnapshot } from "../services/sessions/snapshot";
import { acpRegistryRoutes } from "./acp-registry";
import { agentConfigRoutes, sessionAgentConfigRoutes } from "./agent-config";
import { automationRoutes, projectAutomationRoutes } from "./automations";
import { browserRoutes, sessionBrowserRoutes } from "./browser";
import { chatBridgeRoutes } from "./chat-bridge";
import { controlRoutes } from "./control";
import { denRoutes } from "./den";
import { diagnosticsRoutes } from "./diagnostics";
import { executionRoutes } from "./execution";
import { factoryRoutes, projectFactoryRoutes } from "./factory";
import { forgeRoutes } from "./forges";
import { freebuffRoutes } from "./freebuff";
import { githubRoutes, projectGithubRoutes, prRoutes, sessionGithubRoutes } from "./github";
import { gitlabRoutes, projectGitlabRoutes } from "./gitlab";
import { imageRoutes } from "./images";
import { inboxRoutes } from "./inbox";
import { memoryRoutes } from "./memory";
import { modelProviderRoutes } from "./model-providers";
import { authRoutes, type NetworkRouteContext, networkRoutes } from "./network";
import { conflictRoutes, orchestrationRoutes } from "./orchestration";
import { projectRoutes } from "./projects";
import { remoteAgentRoutes } from "./remote-agents";
import { remoteImageRoutes } from "./remote-image";
import { routerRoutes } from "./routers";
import { searchRoutes } from "./search";
import { sessionFileRoutes } from "./session-files";
import { sessionRoutes } from "./sessions";
import { artifactRoutes, fileRoutes, providerRoutes, secretRoutes, setupRoutes } from "./system";
import { systemUsageRoutes } from "./system-usage";
import { terminalRunRoutes } from "./terminal-run.fork";
import { toolchainRoutes } from "./toolchain";
import { tutorialRoutes } from "./tutorial";
import { updateRoutes } from "./updates";
import { usageRoutes } from "./usage";
import { errorResponse, queryOf } from "./validate";
import { speechRoutes, voiceRoutes } from "./voice";
import { utilityRoutes, workbenchRoutes } from "./workbench";

/**
 * Largest JSON request body: room for a message with a few inline attachments (each at most
 * `MAX_ATTACHMENT_BYTES`, a third more as base64). Files attached in the app don't count: they
 * are uploaded on their own, streamed to disk (`POST /api/artifacts/uploads`).
 */
export const MAX_JSON_BODY_BYTES = 64 * 1024 * 1024;

const jsonLimit = bodyLimit({
  maxSize: MAX_JSON_BODY_BYTES,
  onError: (c) =>
    c.json(
      {
        error: {
          code: "request_too_large",
          message: "The request is larger than 64 MB; attach large files instead of inlining them",
        },
      },
      413,
    ),
});

/** `jsonLimit` on JSON bodies; other bodies (uploads, audio) have limits of their own. */
const limitJsonBodies: MiddlewareHandler = (c, next) =>
  c.req.header("content-type")?.toLowerCase().includes("json") ? jsonLimit(c, next) : next();

export interface ApiContext {
  services: AppServices;
  /** The home runner's connection and every runner (`RunnerHub.status`). */
  runnerStatus: () => Pick<Snapshot, "runner" | "runners">;
  startedAt: number;
  /** Stop the server (and optionally the runner) after the response is sent. */
  shutdown: (opts: { stopRunner: boolean }) => void;
  /** Network access (§15.1). */
  network: NetworkRouteContext;
  /** Remote agent tokens (#176), managed from this computer only. */
  remoteAgents: RemoteAgentStore;
  log?: (message: string) => void;
}

/**
 * HTTP API mounted at `/api`. Routes are chained so `AppType` carries their types for the
 * Hono RPC client used by the web app. Request and response shapes live in
 * `@codeden/contracts` (`api.ts`).
 */
export function createApi(ctx: ApiContext) {
  const s = ctx.services;
  return (
    new Hono()
      .onError((error, c) => errorResponse(error, c, ctx.log))
      .use(limitJsonBodies)
      .get("/health", (c) => {
        const body: HealthResponse = {
          ok: true,
          name: "codeden",
          version: CODEDEN_VERSION,
          uptimeSec: (Date.now() - ctx.startedAt) / 1000,
        };
        return c.json(body);
      })
      .get("/snapshot", (c) => c.json(buildSnapshot(ctx)))
      .get("/activity", (c) => c.json(buildActivity(s)))
      // A session's transcript: whole, or its latest root turns a page at a time (`?turns=`).
      .get("/sessions/:id/snapshot", queryOf(SessionSnapshotQuery), async (c) => {
        // An old archived session may be in cold storage (#640): bring it back before reading.
        await s.sessionArchive.restore(c.req.param("id"));
        return c.json(sessionSnapshot(s, c.req.param("id"), c.req.valid("query")));
      })
      .route("/projects", projectRoutes(s))
      .route("/execution", executionRoutes(s))
      .route("/projects", projectGithubRoutes(s))
      .route("/projects", projectGitlabRoutes(s))
      .route("/projects", projectFactoryRoutes(s))
      .route("/factory", factoryRoutes(s))
      .route("/den", denRoutes(s))
      .route("/tutorial", tutorialRoutes(s))
      .route("/prs", prRoutes(s))
      .route("/github", githubRoutes(s))
      .route("/forges", forgeRoutes(s))
      .route("/gitlab", gitlabRoutes(s))
      .route("/sessions", sessionGithubRoutes(s))
      .route("/sessions", sessionRoutes(s, ctx.network.token))
      .route("/sessions", terminalRunRoutes(s))
      .route("/sessions", workbenchRoutes(s))
      .route("/sessions", sessionBrowserRoutes(s))
      .route("/browser", browserRoutes(s))
      .route("/images", imageRoutes(s))
      .route("/agent-config", agentConfigRoutes(s))
      .route("/voice", voiceRoutes(s))
      .route("/", speechRoutes(s))
      .route("/sessions", sessionAgentConfigRoutes(s))
      .route("/sessions", sessionFileRoutes(s))
      .route("/utility", utilityRoutes(s))
      .route("/inbox", inboxRoutes(s))
      .route("/chat-bridge", chatBridgeRoutes(s.chatBridge))
      .route("/control", controlRoutes(s))
      .route("/memory", memoryRoutes(s))
      .route("/orchestration", orchestrationRoutes(s))
      .route("/conflicts", conflictRoutes(s))
      .route("/automations", automationRoutes(s))
      .route("/projects", projectAutomationRoutes(s))
      .route("/usage", usageRoutes(s))
      .route("/search", searchRoutes(s))
      .route("/setup", setupRoutes(s))
      .route("/providers", providerRoutes(s))
      .route("/routers", routerRoutes(s))
      .route("/model-providers", modelProviderRoutes(s))
      .route("/system", systemUsageRoutes(s.systemUsage, s.gpu))
      .route("/toolchain", toolchainRoutes(s))
      .route("/diagnostics", diagnosticsRoutes(s))
      .route("/updates", updateRoutes(s))
      .route("/freebuff", freebuffRoutes(s))
      .route("/acp-registry", acpRegistryRoutes())
      .route("/artifacts", artifactRoutes(s))
      .route("/remote-image", remoteImageRoutes())
      .route("/secrets", secretRoutes(s))
      .route("/network", networkRoutes(ctx.network))
      .route("/auth", authRoutes(ctx.network))
      .route(
        "/remote-agents",
        remoteAgentRoutes({ store: ctx.remoteAgents, network: ctx.network.network }),
      )
      .route("/", fileRoutes(s))
      .get("/settings", (c) => c.json(s.settings.get()))
      .patch("/settings", async (c) => {
        const patch = (await c.req.json().catch(() => undefined)) as SettingsPatch | undefined;
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          throw badRequest("Expected a JSON object");
        }
        if (
          patch.worktrees !== undefined &&
          (!patch.worktrees ||
            typeof patch.worktrees !== "object" ||
            Array.isArray(patch.worktrees))
        )
          throw badRequest("Expected worktree settings.");
        if (isRemoteRequest(c) && patch.factory && typeof patch.factory === "object") {
          const current = s.settings.get().factory;
          for (const key of ["appPreview", "checkoutFollows"] as const) {
            if (
              key in patch.factory &&
              JSON.stringify(patch.factory[key]) !== JSON.stringify(current[key])
            )
              throw forbidden(
                "Manage the factory preview and checkout settings on the computer running CodeDen.",
              );
          }
        }
        if (isRemoteRequest(c) && patch.worktrees) {
          const current = s.settings.get().worktrees;
          for (const key of [
            "personalBoxProjects",
            "factoryBoxProjects",
            "poolSize",
            "boxDeviceLogin",
            "directory",
            "remoteOnly",
            "factoryBoxBackups",
            "cleanup",
            "afterDays",
            "retireBranches",
          ] as const) {
            if (
              key in patch.worktrees &&
              JSON.stringify(patch.worktrees[key]) !== JSON.stringify(current[key])
            )
              throw forbidden("Manage private runners on the computer running CodeDen.");
          }
        }
        const before = s.settings.get().providers;
        // A registered ACP agent's id is a provider id: never one a provider already has.
        const nextAcpAgents = patch.providers?.acpAgents;
        if (nextAcpAgents !== undefined) {
          const taken = new Set(s.runner.providers().map((p) => p.id));
          for (const agent of nextAcpAgents) {
            if (!before.acpAgents.some((a) => a.id === agent.id) && taken.has(agent.id))
              throw badRequest(
                `"${agent.id}" is already a provider id. Pick another id for this ACP agent.`,
                "provider_id_taken",
              );
          }
        }
        // Ordered models are checked against what the runner lists now (full ids stored, a
        // bare name matched to the one it can only mean, or refused with suggestions): each
        // role's list, and every project's own lists. A provider the runner doesn't have
        // (yet) is left as it is: it can't be judged.
        const custom: Record<string, { id: string; label?: string }[]> = {};
        for (const [id, entries] of Object.entries(s.settings.get().models.custom))
          if (Array.isArray(entries)) custom[id] = entries as { id: string; label?: string }[];
        for (const [id, entries] of Object.entries(patch.models?.custom ?? {}))
          if (Array.isArray(entries)) custom[id] = entries as { id: string; label?: string }[];
        const loaded = withCustomModels(s.runner.providers(), custom);
        if ((patch.providers || patch.factory) && loaded.length > 0) {
          const approved = patch.providers?.approvedPaidModels ?? before.approvedPaidModels;
          const resolve = <T extends { provider: string; model: string }>(
            entries: T[],
            what: string,
          ): T[] => {
            try {
              return resolveFreeModelList(loaded, entries, what, approved);
            } catch (error) {
              const code = (error as { code?: string }).code;
              throw badRequest(
                errorMessage(error),
                code === "unknown_model" ? "unknown_model" : "model_not_free",
              );
            }
          };
          const checkFree = (
            entry: { provider?: string; model?: string | null } | undefined,
            what: string,
            current: { provider: string; model: string | null },
          ) => {
            if (!entry) return;
            const provider = entry.provider !== undefined ? entry.provider : current.provider;
            if (!provider || provider === "auto") {
              if (entry.model)
                throw badRequest(
                  `${what} "${entry.model}" needs a provider: choose one, or set the provider to auto and the model to empty.`,
                  "model_not_free",
                );
              return;
            }
            const model =
              entry.model !== undefined
                ? entry.model
                : provider === current.provider
                  ? current.model
                  : null;
            try {
              assertFreeModel(loaded, { provider, model: model ?? null }, what, approved);
            } catch (error) {
              throw badRequest(errorMessage(error), "model_not_free");
            }
          };
          for (const job of ["docs", "reviewer", "scout"] as const) {
            const entry = patch.factory?.[job];
            if (entry && Array.isArray(entry.models))
              entry.models = resolve(entry.models, `${job} model`);
            checkFree(entry, `${job} default model`, s.settings.get().factory[job]);
          }
          for (const role of ["orchestrator", "pm", "agent"] as const) {
            const entry = patch.providers?.[role];
            if (entry && Array.isArray(entry.models))
              entry.models = resolve(entry.models, `${role} model`);
            checkFree(entry, `${role} default model`, s.settings.get().providers[role]);
          }
          const utility = patch.utilityModel;
          checkFree(utility, "Utility model", s.settings.get().utilityModel);
          const projectModels = patch.providers?.projectModels;
          if (projectModels && typeof projectModels === "object") {
            for (const [projectId, lists] of Object.entries(projectModels)) {
              if (!lists || typeof lists !== "object") continue;
              // A project's own models (e.g. in its `opencode.json`) judge its list: the
              // global catalog would refuse a model that only exists there.
              let catalog = loaded;
              try {
                const project = s.projects.get(projectId);
                catalog = withCustomModels(
                  await projectEffectiveProviders(s.runner, project, s.runner.providers()),
                  custom,
                );
              } catch {
                // No such project (or no runner): the global catalog judges, as before.
              }
              const resolveProject = <T extends { provider: string; model: string }>(
                entries: T[],
              ): T[] => {
                try {
                  return resolveFreeModelList(catalog, entries, "Project model", approved);
                } catch (error) {
                  const code = (error as { code?: string }).code;
                  throw badRequest(
                    errorMessage(error),
                    code === "unknown_model" ? "unknown_model" : "model_not_free",
                  );
                }
              };
              for (const role of ["orchestrator", "pm", "agent"] as const) {
                const models = (lists as Record<string, unknown>)[role];
                if (Array.isArray(models))
                  (lists as Record<string, unknown>)[role] = resolveProject(
                    models as { provider: string; model: string }[],
                  );
              }
            }
          }
        }
        let settings: ReturnType<typeof s.settings.update>;
        try {
          settings = s.settings.update(patch);
        } catch (error) {
          return c.json({ error: { code: "invalid_settings", message: String(error) } }, 400);
        }
        s.store.append([{ type: "settings.updated", sessionId: null, payload: { settings } }]);
        // ACP agents changed: every runner registers, updates or removes them before the
        // response, so a following detection or session start already sees them.
        if (nextAcpAgents !== undefined) {
          try {
            await s.runners.configureAcpAgents?.(settings.providers.acpAgents);
          } catch {
            // A runner that is away gets the list at its next handshake.
          }
        }
        if (patch.imageGeneration) s.images.invalidate();
        // More (or fewer) shared turn slots: waiting turns start, or the line reads the new limit.
        if (patch.sessions?.maxActiveTurns !== undefined) s.sessions.turnLimitChanged();
        // More (or fewer) build lanes: waiting check runs start, or the line reads the new limit.
        if (patch.limits?.buildLanes !== undefined) s.buildLanes.recheck();
        // A new workspaces folder (#172) reaches the home runner at once, so
        // its managed-path checks accept the new root without a restart; the
        // install cache's settings go the same way.
        if (
          patch.worktrees &&
          ("directory" in patch.worktrees || "installCache" in patch.worktrees)
        )
          void s.runner.pushWorktreeRoots?.().catch(() => undefined);
        // A role moved to another provider gets a fresh session there (§8.1). Stopping the old
        // one can take the runner a while, so the response doesn't wait for it; failures are
        // logged by the role sessions.
        if (patch.providers || patch.worktrees?.remoteOnly)
          void s.orchestration.roles.applyProviderSettings(before);
        return c.json(settings);
      })
      .post("/shutdown", async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as { stopRunner?: boolean };
        ctx.shutdown({ stopRunner: body.stopRunner === true });
        return c.json({ ok: true as const });
      })
  );
}

export type ApiRoutes = ReturnType<typeof createApi>;

function buildSnapshot(ctx: ApiContext): Snapshot {
  const s = ctx.services;
  // Read the head first: anything appended later arrives through the WebSocket.
  const seq = s.store.headSeq();
  return {
    seq,
    serverVersion: CODEDEN_VERSION,
    generatedAt: new Date().toISOString(),
    settings: s.settings.get(),
    projects: s.projects.list(),
    sessions: snapshotSessions(s.db),
    archivedSessionCounts: archivedSessionCounts(s.db),
    inbox: s.inbox.list({ status: "open" }),
    automations: s.db.select().from(automations).all().map(rowToAutomation),
    scheduled: s.orchestration.automation.listScheduledRuns(null, 20),
    roleSessions: s.orchestration.roles.refs(),
    ...ctx.runnerStatus(),
  };
}

/** Running and waiting sessions and open inbox items, for the desktop tray and badge (§17). */
function buildActivity(s: AppServices): ActivitySummary {
  const active = s.db
    .select({ status: sessions.status })
    .from(sessions)
    .where(inArray(sessions.status, ["starting", "running", "waiting"]))
    .all() as Array<{ status: Session["status"] }>;
  const open = s.db
    .select({ status: inboxItems.status })
    .from(inboxItems)
    .where(eq(inboxItems.status, "open"))
    .all() as Array<{ status: InboxItem["status"] }>;
  return summarizeActivity(active, open);
}
