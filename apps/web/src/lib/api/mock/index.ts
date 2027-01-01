import {
  type MessageSender,
  Settings,
  type SettingsPatch,
  type StartSessionRequestInit,
  utf8ByteLength,
} from "@codeden/contracts";
import { providerAvailability } from "@/components/composer/model-picker/logic";
import type { CodeDenClient } from "../client";
import { ApiRequestError } from "../http";
import { startAmbient } from "./ambient";
import { mockArchivedPage } from "./archived";
import { mockAutomationsApi } from "./automations";
import { scriptedCompaction } from "./compact";
import { mockDenApi } from "./den";
import { mockExportSession } from "./export-session";
import { mockFactoryApi } from "./factory";
import { startFactoryDemo } from "./factory-demo";
import { mockFeatureApis } from "./feature-apis";
import { makeSession } from "./fixtures/helpers";
import { setupChecks } from "./fixtures/ops";
import { mockInboxBulkApi } from "./inbox-bulk";
import { type Script, scriptedTurn, uid } from "./live";
import { mockOrchestration } from "./orchestration";
import { mockProjectApi } from "./projects";
import { MockQueue } from "./queue";
import { respond } from "./responses";
import { mockSearch } from "./search";
import { mockTutorialApi } from "./tutorial";
import { workbenchApi } from "./workbench-api";
import { MockWorld } from "./world";

const delay = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

function deepMerge<T>(base: T, patch: unknown): T {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return patch as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    // Like the server: null over an object or a missing key removes it (record overrides).
    const current = out[k];
    if (
      v === null &&
      (current === undefined ||
        (typeof current === "object" && current !== null && !Array.isArray(current)))
    ) {
      delete out[k];
    } else out[k] = deepMerge(current, v);
  }
  return out as T;
}

export interface MockClientOptions {
  /** Start background activity (streaming sessions). Off in tests. */
  ambient?: boolean;
}

/** Fully featured in-memory client with rich fixtures and scripted live events. */
export function createMockClient(opts: MockClientOptions = {}): CodeDenClient {
  const world = new MockWorld();
  const running = new Map<string, Script>();
  const queue = new MockQueue(world);
  if (opts.ambient) {
    startAmbient(world);
    startFactoryDemo(world);
  }

  const runTurn = (sessionId: string, text: string, from?: MessageSender) => {
    const script = scriptedTurn(world, sessionId, { text, ...(from ? { from } : {}) }, () => {
      running.delete(sessionId);
      const next = queue.shift(sessionId);
      if (next) runTurn(sessionId, next.input.text);
    });
    running.set(sessionId, script.start());
  };

  const createSession = (
    projectId: string,
    prompt: string,
    workKey: string,
    planMode = false,
    input?: StartSessionRequestInit,
  ) => {
    const id = uid("s");
    const project = world.snapshot.projects.find((p) => p.id === projectId);
    const session = makeSession({
      id,
      projectId,
      role: "agent",
      status: "starting",
      provider: input?.provider ?? "claude",
      model: input?.model ?? "opus",
      effort: input?.effort ?? null,
      speed: input?.speed ?? null,
      purpose: prompt.split(/[.\n]/)[0]?.slice(0, 60) ?? "New session",
      workKey,
      planMode,
      branch: `codeden/${id.slice(2, 10)}`,
      baseBranch: "main",
      worktreePath: `~/.codeden/wt/${project?.slug ?? "project"}/${id.slice(2, 10)}`,
      createdAt: new Date().toISOString(),
    });
    world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
    runTurn(id, prompt);
    return id;
  };

  const factory = mockFactoryApi(world);
  const client: CodeDenClient = {
    kind: "mock",
    getSnapshot: () => delay(world.snapshot, 150),
    getAcpRegistry: () =>
      delay({
        agents: [
          {
            id: "auggie",
            name: "Auggie CLI",
            version: "1.3.1",
            description: "An ACP agent from the registry",
            license: "proprietary",
            command: "npx",
            args: ["-y", "@augmentcode/auggie@1.3.1", "--acp"],
            distribution: "npx" as const,
          },
        ],
      }),
    // The mock's sessions are short: it always answers with the whole session.
    getSessionSnapshot: (id) => delay(world.sessionSnapshot(id), 120),
    searchTranscripts: (req) => delay(mockSearch(world, req), 150),
    subscribe: (fromSeq, onMessage) => world.subscribe(fromSeq, onMessage),
    // Agent events arrive on the global stream in the mock, so a watch only says that it's current.
    watchSession(sessionId, seq, onMessage) {
      const tell = () =>
        onMessage({ type: "transcript", sessionId, seq, threads: [], turns: [], items: [] });
      const timer = setTimeout(tell, 0);
      return () => clearTimeout(timer);
    },
    watchActivity: () => () => {},
    onConnectionChange(listener) {
      listener("open");
      return () => {};
    },
    getSessionDetail: (id) =>
      delay(
        {
          session: world.sessionSnapshot(id).session,
          usage: null,
          followups: null,
          startMeta: null,
          queuedMessages: queue.count(id),
        },
        60,
      ),
    getSessions: (ids) =>
      delay(
        world.snapshot.sessions.filter((s) => ids.includes(s.id)),
        60,
      ),
    getDelegateChildren: (_id: string) => delay([], 60),
    listArchivedSessions: (projectId, query) =>
      delay(mockArchivedPage(world.snapshot.sessions, projectId, query), 80),
    getToolOutput(sessionId, itemId) {
      const item = world.item(sessionId, itemId);
      if (item?.kind !== "tool_call") return Promise.reject(new Error("No such tool call"));
      const text = item.output?.text ?? "";
      const totalBytes = utf8ByteLength(text);
      const truncated = item.output?.truncated ?? false;
      const outputBytes = Math.max(totalBytes, item.output?.totalBytes ?? totalBytes);
      return delay({ itemId, text, totalBytes, truncated, outputBytes }, 80);
    },

    uploadAttachment: (file) =>
      delay(
        {
          uploadId: crypto.randomUUID(),
          name: file.name || "attachment",
          mediaType: file.type || "application/octet-stream",
          sizeBytes: file.size,
        },
        40,
      ),

    async sendMessage(sessionId, input, mode) {
      const active = running.get(sessionId);
      // Like the server: while a turn runs, a sent message waits in the queue; only steer
      // reaches the running turn.
      if (active && mode !== "steer") {
        queue.push(sessionId, { text: input.text, attachments: input.attachments ?? [] });
        return;
      }
      if (active && mode === "steer") {
        const t = world.transcript(sessionId);
        const turnId = t.threads[t.rootThreadId ?? ""]?.turnIds.at(-1);
        if (turnId && t.rootThreadId)
          world.emitAgent(sessionId, {
            type: "item.completed",
            threadId: t.rootThreadId,
            turnId,
            item: {
              id: uid("u"),
              kind: "user_message",
              status: "completed",
              input: { text: input.text, attachments: input.attachments ?? [] },
            },
          });
        return;
      }
      runTurn(sessionId, input.text);
      // A prompt about the browser has the mock agent use it, as a real one would (§12.2).
      if (/\bbrowser\b/i.test(input.text)) setTimeout(() => world.agentBrowser(sessionId), 800);
    },
    async interrupt(sessionId) {
      queue.clear(sessionId);
      running.get(sessionId)?.cancel();
      running.delete(sessionId);
      const t = world.transcript(sessionId);
      const thread = t.threads[t.rootThreadId ?? ""];
      const turnId = thread?.turnIds.at(-1);
      if (thread && turnId && t.turns[turnId]?.status === "running") {
        world.emitAgent(sessionId, {
          type: "turn.interrupted",
          threadId: thread.id,
          turnId,
          reason: "user",
        });
      }
      world.updateSession(sessionId, { status: "idle" });
    },
    async compactSession(sessionId) {
      const session = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (running.has(sessionId) || session?.status === "running") {
        throw new ApiRequestError(409, "turn_running", "A turn is running: compact once it ends.");
      }
      const script = scriptedCompaction(world, sessionId, () => {
        running.delete(sessionId);
        const next = queue.shift(sessionId);
        if (next) runTurn(sessionId, next.input.text);
      });
      running.set(sessionId, script.start());
      return { status: "compacting" as const };
    },
    async checkTerminalRun(sessionId, command) {
      const session = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!session) throw new ApiRequestError(404, "session_not_found", "No such session");
      const readOnly =
        session.role !== "agent" || session.autonomy === "read_only" || session.planMode === true;
      // The real decision comes from the server's classifier; the mock only needs a believable
      // spread for the UI: plain reads run, writes are flagged, read-only sessions refuse them.
      const writes =
        /(^|[;&|]\s*)(rm|rmdir|del|mv|chmod|chown|sudo|kill|git\s+push|npm\s+i|pnpm\s+add|curl|wget)\b|>>?/.test(
          command,
        );
      if (!writes) return { decision: "allow" as const };
      return readOnly
        ? {
            decision: "deny" as const,
            reason: "Writing is not allowed in a read-only session",
          }
        : { decision: "ask" as const, reason: "This command can change files" };
    },
    async rewindSession(sessionId, req) {
      const session = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (
        running.has(sessionId) ||
        session?.status === "running" ||
        session?.status === "waiting"
      ) {
        throw new ApiRequestError(409, "turn_running", "A turn is running: rewind once it ends.");
      }
      const threadId = world.transcript(sessionId).rootThreadId ?? `t-${sessionId}`;
      world.emitAgent(sessionId, {
        type: "item.completed",
        threadId,
        turnId: req.turnId,
        item: {
          id: uid("n"),
          kind: "notice",
          status: "completed",
          level: "info",
          code: "rewound",
          message: `Rewound (${req.scope}) to the end of that turn.`,
          data: { turnId: req.turnId, scope: req.scope },
        },
      });
      const summarizeMode = req.summarizeFocus ? ("whole" as const) : ("none" as const);
      if (req.summarizeFocus) {
        const script = scriptedCompaction(world, sessionId, () => running.delete(sessionId));
        running.set(sessionId, script.start());
      }
      return {
        turnId: req.turnId,
        scope: req.scope,
        checkpointIndex: req.scope === "conversation" ? null : 0,
        restored: [],
        deleted: [],
        summarizeMode,
      };
    },
    async limitedAction(sessionId, action) {
      const session = world.session(sessionId);
      if (!session?.limited) {
        throw new ApiRequestError(409, "not_limited", "This session is not limited.");
      }
      if (action === "stop") {
        world.updateSession(sessionId, { status: "stopped", limited: null });
      } else if (action === "resume_now") {
        world.updateSession(sessionId, { limited: null });
      } else {
        world.updateSession(sessionId, {
          limited: {
            ...session.limited,
            choice: action,
            snoozedUntil: action === "snooze" ? session.limited.resetsAt : null,
          },
        });
      }
      return world.session(sessionId) ?? session;
    },
    async rewindPreview(sessionId, turnId) {
      if (!world.snapshot.sessions.some((s) => s.id === sessionId)) {
        throw new Error("Session not found");
      }
      return { turnId, checkpointIndex: 0, losses: [], dirty: [] };
    },
    async respond(sessionId, requestId, response) {
      const script = respond(world, sessionId, requestId, response);
      if (script) running.set(sessionId, script.start());
    },
    async startSession(input) {
      const prompt = input.input?.text ?? "";
      const projectId = input.projectId ?? "";
      const workKey = input.workKey ?? `request:${uid("w")}`;
      const clash = world.snapshot.sessions.find(
        (s) =>
          s.projectId === projectId &&
          s.workKey === workKey &&
          ["running", "waiting", "starting", "queued"].includes(s.status),
      );
      // Like the server, a decision settles the conflict (wait and force start at once here).
      const decision = clash ? input.conflict : undefined;
      if (decision?.resolution === "skip") return { status: "skipped" };
      if (decision?.resolution === "join") {
        await client.sendMessage(decision.sessionId, { text: prompt }, "queue");
        return { status: "joined", sessionId: decision.sessionId };
      }
      if (clash && !decision) {
        return {
          status: "conflict",
          existing: [
            {
              kind: "session",
              id: clash.id,
              sessionId: clash.id,
              projectId: clash.projectId,
              startedBy: clash.startedBy,
              purpose: clash.purpose,
              workKey: clash.workKey,
              scope: clash.scope,
              progress: clash.progress,
              status: clash.status,
              startedAt: clash.createdAt,
            },
          ],
        };
      }
      return {
        status: "started",
        sessionId: createSession(projectId, prompt, workKey, input.planMode === true, input),
      };
    },
    async stopSession(sessionId) {
      queue.clear(sessionId);
      running.get(sessionId)?.cancel();
      // Like the server: a session that already finished keeps its status.
      const status = world.snapshot.sessions.find((s) => s.id === sessionId)?.status;
      if (status === "completed" || status === "failed" || status === "stopped") return;
      world.updateSession(sessionId, { status: "stopped", endedAt: new Date().toISOString() });
    },
    async forkSession(sessionId, req) {
      const source = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!source) throw new Error("Session not found");
      if (running.has(sessionId)) throw new Error("Wait for the running turn to finish");
      const id = uid("s");
      const project = world.snapshot.projects.find((p) => p.id === source.projectId);
      // The named turn's number among the source's own turns, like the server records it.
      const t = world.transcript(sessionId);
      const turnNumber = req?.turnId
        ? (t.threads[t.rootThreadId ?? ""]?.turnIds.indexOf(req.turnId) ?? -1) + 1
        : 0;
      const session = makeSession({
        ...source,
        id,
        title: req?.title ?? `${source.title ?? source.purpose} (fork)`,
        status: "idle",
        startedBy: { kind: "user" },
        parentSessionId: null,
        pr: null,
        progress: null,
        result: null,
        archivedAt: null,
        worktreeRemovedAt: null,
        branch: `codeden/${id.slice(2, 10)}`,
        worktreePath: `~/.codeden/wt/${project?.slug ?? "project"}/${id.slice(2, 10)}`,
        forkedFrom: {
          sessionId,
          checkpoint: null,
          ...(req?.turnId ? { turnId: req.turnId } : {}),
          ...(turnNumber > 0 ? { turnNumber } : {}),
        },
        rootThreadId: `t-${id.slice(2)}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        endedAt: null,
      });
      world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
      return delay({ sessionId: id }, 200);
    },
    exportSession: (sessionId) => delay(mockExportSession(world.sessionSnapshot(sessionId)), 150),
    async handoffSession(sessionId, req) {
      const source = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!source) throw new Error("Session not found");
      if (running.has(sessionId)) throw new Error("Wait for the running turn to finish");
      const target = world.snapshot.runner.providers.find((p) => p.id === req.provider);
      if (!target) throw new Error(`Provider ${req.provider} is not available`);
      const id = uid("s");
      const project = world.snapshot.projects.find((p) => p.id === source.projectId);
      const same = target.id === source.provider;
      const now = new Date().toISOString();
      const session = makeSession({
        ...source,
        id,
        provider: target.id,
        model: req.model ?? (same ? source.model : null),
        effort: req.effort ?? (same ? source.effort : null),
        title: req.title ?? `${source.title ?? source.purpose} (to ${target.displayName})`,
        status: "starting",
        startedBy: { kind: "user" },
        parentSessionId: null,
        pr: null,
        progress: null,
        result: null,
        resumeToken: null,
        archivedAt: null,
        worktreeRemovedAt: null,
        branch: `codeden/${id.slice(2, 10)}`,
        worktreePath: `~/.codeden/wt/${project?.slug ?? "project"}/${id.slice(2, 10)}`,
        forkedFrom: { sessionId, checkpoint: null, kind: "handoff" },
        rootThreadId: `t-${id.slice(2)}`,
        createdAt: now,
        updatedAt: now,
        endedAt: null,
      });
      world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
      const brief = [
        `You are taking over a coding task from another CodeDen session, "${source.title ?? source.purpose}". You don't have its conversation: this brief is what it did.`,
        `## The task\n\n${source.purpose}`,
        "## Where it got to\n\nThe server writes this from the session's transcript.",
        req.note
          ? `## What to do next (from the user)\n\n${req.note}`
          : "## What to do next\n\nContinue the work where it left off.",
      ].join("\n\n");
      runTurn(id, brief, "codeden");
      return delay({ sessionId: id }, 400);
    },
    async reviewSession(sessionId, req) {
      const source = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!source) throw new Error("Session not found");
      if (running.has(sessionId)) throw new Error("Wait for the running turn to finish");
      const target = world.snapshot.runner.providers.find((p) => p.id === req.provider);
      if (!target) throw new Error(`Provider ${req.provider} is not available`);
      if (!target.capabilities.readOnly) {
        throw new Error(`${target.displayName} cannot run sessions with read-only permissions`);
      }
      const id = uid("s");
      const project = world.snapshot.projects.find((p) => p.id === source.projectId);
      const same = target.id === source.provider;
      const now = new Date().toISOString();
      const session = makeSession({
        ...source,
        id,
        provider: target.id,
        model: req.model ?? (same ? source.model : null),
        effort: req.effort ?? (same ? source.effort : null),
        autonomy: "read_only",
        planMode: false,
        title: req.title ?? `Review: ${source.title ?? source.purpose}`,
        workKey: `review:${source.id}`,
        status: "starting",
        startedBy: { kind: "user" },
        parentSessionId: null,
        pr: null,
        progress: null,
        result: null,
        resumeToken: null,
        archivedAt: null,
        worktreeRemovedAt: null,
        branch: `codeden/${id.slice(2, 10)}`,
        worktreePath: `~/.codeden/wt/${project?.slug ?? "project"}/${id.slice(2, 10)}`,
        forkedFrom: { sessionId, checkpoint: null, kind: "review" },
        rootThreadId: `t-${id.slice(2)}`,
        createdAt: now,
        updatedAt: now,
        endedAt: null,
      });
      world.emitDomain({ type: "session.created", sessionId: null, payload: { session } });
      const brief = [
        `You are an independent reviewer. Review the changes another CodeDen session made, "${source.title ?? source.purpose}". This session is read-only.`,
        `## The task\n\n${source.purpose}`,
        req.focus ? `## What to focus on (from the user)\n\n${req.focus}` : "",
        "## Your review\n\nThe verdict (**Approve** or **Request changes**), then the findings, most severe first.",
      ]
        .filter(Boolean)
        .join("\n\n");
      runTurn(id, brief, "codeden");
      return delay({ sessionId: id }, 400);
    },
    queue: queue.api({
      running: (sessionId) => running.has(sessionId),
      steer: (sessionId, input) => client.sendMessage(sessionId, input, "steer"),
      interrupt: async (sessionId) => {
        // Like the server's interrupt-and-send: end the turn, keep the queue.
        running.get(sessionId)?.cancel();
        running.delete(sessionId);
        const t = world.transcript(sessionId);
        const thread = t.threads[t.rootThreadId ?? ""];
        const turnId = thread?.turnIds.at(-1);
        if (thread && turnId && t.turns[turnId]?.status === "running") {
          world.emitAgent(sessionId, {
            type: "turn.interrupted",
            threadId: thread.id,
            turnId,
            reason: "user",
          });
        }
        world.updateSession(sessionId, { status: "idle" });
      },
      deliver: (sessionId) => {
        const next = queue.shift(sessionId);
        if (next) runTurn(sessionId, next.input.text);
      },
    }),
    async archiveSession(sessionId) {
      running.get(sessionId)?.cancel();
      const now = new Date().toISOString();
      const before = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!before) throw new Error("Session not found");
      world.updateSession(sessionId, {
        status: before.status === "running" ? "stopped" : before.status,
        archivedAt: now,
        worktreeRemovedAt: before.worktreePath ? now : null,
      });
      const session = world.snapshot.sessions.find((s) => s.id === sessionId) ?? before;
      return {
        session,
        worktree: { status: before.worktreePath ? "removed" : "none", message: null },
      };
    },
    async unarchiveSession(sessionId) {
      world.updateSession(sessionId, { archivedAt: null });
      const session = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!session) throw new Error("Session not found");
      return session;
    },
    async cancelWorktreeRemoval(sessionId) {
      const before = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!before) throw new Error("Session not found");
      const cleanup = before.workspace?.cleanup;
      world.updateSession(sessionId, {
        workspace: {
          ...before.workspace,
          cleanup: {
            attempts: cleanup?.attempts ?? 0,
            ...(cleanup?.lastError ? { lastError: cleanup.lastError } : {}),
            cancelled: true,
          },
        },
      });
      const session = world.snapshot.sessions.find((s) => s.id === sessionId);
      if (!session) throw new Error("Session not found");
      return session;
    },

    async resolveInbox(itemId, resolution) {
      const item = world.snapshot.inbox.find((i) => i.id === itemId);
      if (!item) throw new Error("Inbox item not found");
      const now = new Date().toISOString();
      const next = {
        ...item,
        resolvedAt: now,
        updatedAt: now,
        status: resolution.status ?? ("resolved" as const),
        resolution: resolution.note ? { note: resolution.note } : null,
      };
      world.emitDomain({ type: "inbox.updated", sessionId: null, payload: { item: next } });
      return next;
    },
    async retryInbox(itemId) {
      const item = world.snapshot.inbox.find((i) => i.id === itemId);
      if (!item) throw new Error("Inbox item not found");
      const session = world.snapshot.sessions.find((s) => s.id === item.sessionId);
      // Like the server: a provider that can't run refuses the retry with what fixes it.
      const availability = providerAvailability(session?.provider ?? "", setupChecks);
      if (!availability.ready) {
        throw new ApiRequestError(
          409,
          "provider_unavailable",
          `${availability.detail ?? availability.reason}${availability.command ? `: run \`${availability.command}\`` : ""}`,
        );
      }
      return client.resolveInbox(itemId, { status: "resolved", note: "retry" });
    },
    ...mockInboxBulkApi(world),
    async answerInbox(answers) {
      const results = [];
      for (const { id, answer } of answers) {
        const item = world.snapshot.inbox.find((i) => i.id === id);
        if (item?.kind !== "message" || !item.decision) {
          results.push({ id, ok: false, error: "Not a factory decision" });
          continue;
        }
        if (item.sessionId && world.snapshot.sessions.some((s) => s.id === item.sessionId))
          await client.sendMessage(item.sessionId, { text: answer, attachments: [] }, "queue");
        const now = new Date().toISOString();
        world.emitDomain({
          type: "inbox.updated",
          sessionId: null,
          payload: {
            item: {
              ...item,
              status: "resolved" as const,
              resolution: { by: "user", answer },
              resolvedAt: now,
              updatedAt: now,
            },
          },
        });
        results.push({ id, ok: true });
      }
      return { results };
    },
    ...mockProjectApi(world),
    automations: mockAutomationsApi(world),
    factory,
    ...mockDenApi(world, factory),
    tutorial: mockTutorialApi(world, factory),
    // The mock carries no cross-project day state: a quiet day, said plainly.
    async dailyControlSummary() {
      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      return { day, generatedAt: now.toISOString(), projects: [] };
    },
    async listDecisions() {
      return { groups: [] };
    },
    async recordDecision(req) {
      const now = new Date().toISOString();
      const decision = {
        id: `dec_${crypto.randomUUID()}`,
        scope: req.scope,
        topic: req.topic,
        topicKey: req.topic.toLowerCase().trim(),
        body: req.body,
        createdBy: "owner" as const,
        createdAt: now,
        supersedesId: null,
        status: "active" as const,
      };
      return { decision, superseded: null };
    },

    async updateSettings(patch: SettingsPatch) {
      const settings = Settings.parse(deepMerge(world.snapshot.settings, patch));
      world.emitDomain({ type: "settings.updated", sessionId: null, payload: { settings } });
      return settings;
    },
    ...workbenchApi(world),
    ...mockFeatureApis(world),
    ...mockOrchestration(world, {
      sendMessage: (id, input, mode) => client.sendMessage(id, input, mode),
      createSession,
    }),
  };
  return client;
}
