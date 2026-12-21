import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type AgentEvent,
  type AutonomyLevel,
  PROVIDER_SUSPENDED_MESSAGE,
  PROVIDER_SUSPENDED_NOTICE,
  type ReasoningEffort,
  type RouterRuntime,
  type RuntimeResponse,
  type SessionOptions,
  type UserInput,
} from "@codeden/contracts";
import { type ProviderSession, ProviderSessionError, type SessionConfigChange } from "../adapter";
import { ApprovalBroker } from "../approvals";
import { AsyncQueue } from "../async-queue";
import type { ResolvedCommand } from "../util/exec";
import { type ApprovalDeps, handleForm, handlePermission } from "./approvals";
import { isOpenCodeTransportFailure, seg } from "./client";
import { OpenCodeCommands, type OpenCodeRoute, runCommand, withSkill } from "./commands";
import {
  isMissingMcpRoute,
  mcpName,
  openCodeConfig,
  registerSessionMcp,
  toPromptBody,
} from "./config";
import { retryOnDatabaseContention } from "./database";
import { GO_ACTIVE_CODE, type TurnOutcome } from "./errors";
import { noticeEvent, type SessionNotice, userMessageEvent } from "./items";
import { OpenCodeEventMapper } from "./mapper";
import { OpenCodePolicy } from "./policy";
import { type OpenCodeServerLease, type OpenCodeServerPool, openCodeServerKey } from "./pool";
import { readProjectConfig } from "./project-config";
import type { OcEvent } from "./protocol";
import type { OpenCodeServer } from "./server";
import { mcpServerNames, OpenCodeModelChoice, openOrResume } from "./session-open";

/** How long a session's server stays up after its last turn before it is closed (issue #4). */
export const OPENCODE_IDLE_CLOSE_MS = 5 * 60_000;

export interface OpenCodeSessionConfig {
  executable: ResolvedCommand;
  /** The servers this runner's OpenCode sessions share (issue #170). */
  servers: OpenCodeServerPool;
  /**
   * Whether this OpenCode has the runtime MCP route (a shared server registers each session's
   * MCP servers at its own directory). `supported: false` once an older one said no: its
   * sessions get their MCP servers in a private server's process config instead.
   */
  mcpRuntime?: { supported?: boolean };
  /** Directory of the env-guard plugin (`guardPluginDir()`); none in some tests. */
  pluginDir?: string;
  /** Reasoning efforts a model (CodeDen id) offers, from the model list. */
  modelEfforts?: (model: string) => readonly ReasoningEffort[] | undefined;
  /** Context window of a model (CodeDen id), from the model list. */
  contextWindow?: (model: string | undefined) => number | undefined;
  interruptTimeoutMs?: number;
  startTimeoutMs?: number;
  /** How long the server is kept after the last turn (tests shorten it); `0` keeps it. */
  idleTimeoutMs?: number;
  /** Waits before retrying a step that hit the shared database's contention (tests shorten it). */
  databaseRetryDelaysMs?: readonly number[];
  /** Timeout of each HTTP request to the server (tests shorten it). */
  requestTimeoutMs?: number;
  /** Aborting stops waiting for a server start (a shared server keeps serving the others). */
  signal?: AbortSignal;
  /** The user's routers at boot time (`provider.configure`), as custom providers. */
  routers?: () => readonly RouterRuntime[];
  /** Called when OpenCode refuses a Zen model because the account's OpenCode Go is active. */
  onGoActive?: () => void;
}

/**
 * An OpenCode session (§7.2): one OpenCode session, created in the session's working directory,
 * on a server shared with the runner's other OpenCode sessions whose server-start settings
 * match (`OpenCodeServerPool`, issue #170). OpenCode keeps the conversation in its own database,
 * so after a crash or restart the next `send()` gets a server again and continues the same
 * OpenCode session (the resume token). Each session keeps its own folder, permissions, model
 * and MCP servers; the shared server only saves the process.
 */
export class OpenCodeSession implements ProviderSession {
  readonly events = new AsyncQueue<AgentEvent>();
  private readonly mapper: OpenCodeEventMapper;
  private readonly broker: ApprovalBroker;
  private readonly policy: OpenCodePolicy;
  /** The `/` commands and skills OpenCode lists for the worktree, and how input is routed. */
  private readonly commands: OpenCodeCommands;
  private server: OpenCodeServer | undefined;
  private lease: OpenCodeServerLease | undefined;
  private starting: Promise<OpenCodeServer> | undefined;
  /** A suspension still closing the old server: the next boot waits for it (#99). */
  private suspending: Promise<void> | undefined;
  private stream: AbortController | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Background shells (`shell.created`–`shell.exited`) still running on this server. */
  private readonly liveShells = new Set<string>();
  private closed = false;
  private turnPending = false;
  /** The model and effort, and a change queued for the next turn. */
  private readonly models: OpenCodeModelChoice;
  /** Worktree and MCP server names for labelling tool calls; names grow once `/api/mcp` answers. */
  private readonly toolCtx: { cwd: string; mcpServers: string[] };
  /** Instructions that could not be set on the session go in front of the next prompt. */
  private inlineInstructions: string | undefined;
  /** Warnings for the next turn; `shown` keeps one from repeating after a server restart. */
  private readonly notices = { pending: [] as SessionNotice[], shown: new Set<string>() };
  /** The prompt being sent: recorded as the user message of its turn once the turn starts. */
  private pendingInput: { turnId: string; input: UserInput } | undefined;

  constructor(
    private readonly opts: SessionOptions,
    private readonly config: OpenCodeSessionConfig,
  ) {
    const emit = (event: AgentEvent) => {
      if (event.type === "turn.started" && event.threadId === this.mapper.rootThreadId) {
        this.cancelIdleClose();
      }
      if (
        (event.type === "turn.completed" ||
          event.type === "turn.failed" ||
          event.type === "turn.interrupted") &&
        event.threadId === this.mapper.rootThreadId
      ) {
        this.turnPending = false;
        this.armIdleClose();
      }
      if (event.type === "turn.failed" && event.error.code === GO_ACTIVE_CODE) {
        this.config.onGoActive?.();
      }
      this.events.push(event);
      // The turn opens (on OpenCode's execution event or once the prompt is queued, whichever
      // comes first): its user message comes before anything the agent does.
      const pending = this.pendingInput;
      if (event.type === "turn.started" && pending?.turnId === event.turnId) {
        this.pendingInput = undefined;
        this.events.push(userMessageEvent(event.threadId, event.turnId, pending.input));
      }
    };
    this.toolCtx = { cwd: opts.cwd, mcpServers: opts.mcpServers.map((s) => mcpName(s.name)) };
    this.mapper = new OpenCodeEventMapper({
      sessionId: opts.sessionId,
      emit,
      tools: this.toolCtx,
      contextWindow: (model) => config.contextWindow?.(model),
    });
    this.mapper.rootSession = opts.resumeToken;
    this.broker = new ApprovalBroker(emit);
    this.policy = new OpenCodePolicy(
      opts.autonomy,
      {
        cwd: opts.cwd,
        extraRoots: opts.additionalDirectories,
        ...(opts.ownRepo ? { ownRepo: opts.ownRepo } : {}),
        ...(opts.defaultBranch ? { defaultBranch: opts.defaultBranch } : {}),
        ...(opts.codedenHome ? { codedenHome: opts.codedenHome } : {}),
        ...(opts.codedenWorktreeRoots ? { codedenWorktreeRoots: opts.codedenWorktreeRoots } : {}),
        ...(opts.artifactsDir ? { artifactsDir: opts.artifactsDir } : {}),
        ...(opts.modelMayTrain ? { modelMayTrain: true } : {}),
        ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
      },
      opts.readOnly ?? false,
    );
    this.models = new OpenCodeModelChoice(opts.model, opts.effort, config.modelEfforts);
    this.commands = new OpenCodeCommands(opts.cwd, (commands) =>
      this.events.push({ type: "session.updated", commands }),
    );
  }

  /** Start the server and open (or resume) the OpenCode session. */
  async start(): Promise<void> {
    this.events.push({ type: "thread.started", thread: { id: this.mapper.rootThreadId } });
    await this.ensureServer();
  }

  resumeToken(): string | undefined {
    return this.mapper.rootSession;
  }

  /** Model/effort for the next turn on; OpenCode switches the session's model. */
  async configure(change: SessionConfigChange): Promise<void> {
    this.models.queue(change);
    if (change.modelMayTrain !== undefined) this.policy.setModelMayTrain(change.modelMayTrain);
  }

  /** Applies from the next permission request, inside a running turn too (`liveAutonomy`). */
  async setAutonomy(level: AutonomyLevel): Promise<void> {
    this.policy.setAutonomy(level);
  }

  async send(input: UserInput): Promise<void> {
    if (this.closed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turnPending || this.mapper.currentTurnId) {
      throw new ProviderSessionError("turn_running", "A turn is already running");
    }
    this.turnPending = true;
    this.cancelIdleClose();
    const turnId = `turn-${randomUUID()}`;
    let server: OpenCodeServer | undefined;
    try {
      server = await this.ensureServer();
      await this.applyModelChange(server);
      const route = await this.commands.resolve(input.text, server.client);
      this.mapper.pendingTurnId = turnId;
      this.pendingInput = { turnId, input };
      const refused = await this.dispatch(server, input, route);
      this.mapper.beginTurn(turnId);
      if (refused) this.mapper.endTurn(refused);
      else this.flushNotice();
    } catch (error) {
      if (this.mapper.pendingTurnId === turnId) this.mapper.pendingTurnId = undefined;
      if (this.pendingInput?.turnId === turnId) this.pendingInput = undefined;
      if (this.mapper.currentTurnId === turnId) {
        this.mapper.endTurn({ type: "failed", message: errorMessage(error), code: "send_failed" });
      }
      this.turnPending = false;
      if (server) this.dropWedgedServer(server, error);
      this.armIdleClose();
      throw error;
    }
  }

  /**
   * Compact the session now (`POST /api/session/:id/compact`): OpenCode queues a compaction and
   * runs it as an execution of its own, which opens and ends the turn like a prompt's, with its
   * `session.compaction.*` events as the notices. No user message.
   */
  async compact(): Promise<void> {
    if (this.closed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.turnPending || this.mapper.currentTurnId) {
      throw new ProviderSessionError("turn_running", "A turn is already running");
    }
    this.turnPending = true;
    this.cancelIdleClose();
    const turnId = `turn-${randomUUID()}`;
    let used: OpenCodeServer | undefined;
    try {
      const server = await this.ensureServer();
      used = server;
      this.mapper.pendingTurnId = turnId;
      await retryOnDatabaseContention(
        () => server.client.post(`/api/session/${seg(this.sessionId())}/compact`, {}),
        this.config.databaseRetryDelaysMs,
      );
      this.mapper.beginTurn(turnId);
      this.flushNotice();
    } catch (error) {
      if (this.mapper.pendingTurnId === turnId) this.mapper.pendingTurnId = undefined;
      if (this.mapper.currentTurnId === turnId) {
        this.mapper.endTurn({
          type: "failed",
          message: errorMessage(error),
          code: "compact_failed",
        });
      }
      this.turnPending = false;
      if (used) this.dropWedgedServer(used, error);
      this.armIdleClose();
      throw error;
    }
  }

  /** Delivered at the next step boundary of the running turn (`delivery: "steer"`). */
  async steer(input: UserInput): Promise<void> {
    const server = this.server;
    const turnId = this.mapper.currentTurnId;
    if (!turnId || !server || server.exited) {
      throw new ProviderSessionError("no_turn", "No turn is running");
    }
    // OpenCode refused a busy shared database before queueing: retrying queues it once (#16).
    await retryOnDatabaseContention(
      () =>
        server.client.post(
          `/api/session/${seg(this.sessionId())}/prompt`,
          toPromptBody(input, "steer"),
        ),
      this.config.databaseRetryDelaysMs,
    );
    this.events.push(userMessageEvent(this.mapper.rootThreadId, turnId, input));
  }

  async interrupt(): Promise<void> {
    const turnId = this.mapper.currentTurnId;
    const server = this.server;
    if (!turnId || !server) return;
    this.broker.cancelAll();
    try {
      // An interrupt is idempotent, so a busy-database refusal is retried (#16); without it
      // the turn keeps running on OpenCode's side after CodeDen ended it locally.
      await retryOnDatabaseContention(() =>
        server.client.post(`/api/session/${seg(this.sessionId())}/interrupt`),
      );
    } catch {
      // Server gone or the turn already over; the timeout below closes the turn.
    }
    setTimeout(() => {
      if (this.mapper.currentTurnId === turnId) this.mapper.endTurn({ type: "interrupted" });
    }, this.config.interruptTimeoutMs ?? 10_000).unref();
  }

  async respond(requestId: string, response: RuntimeResponse): Promise<void> {
    this.broker.respond(requestId, response);
  }

  /**
   * Release this session's server while idle (#99): the resume token is already recorded, so
   * the next `send()` gets a server again and resumes the same OpenCode session. On a shared
   * server the process stays for the sessions still using it and closes with the last one
   * (issue #170). The internal idle timer (`armIdleClose`) calls this too; the runner's sweep
   * calls it for every provider alike.
   */
  async suspend(): Promise<void> {
    if (this.closed) throw new ProviderSessionError("closed", "Session is closed");
    if (this.suspending) return this.suspending;
    const server = this.server;
    const lease = this.lease;
    if (!server || server.exited) return;
    if (this.busy || !this.mapper.rootSession) {
      throw new ProviderSessionError("busy", "Session is busy");
    }
    this.cancelIdleClose();
    this.server = undefined;
    this.lease = undefined;
    this.liveShells.clear();
    this.stream?.abort();
    this.stream = undefined;
    const done = (async () => {
      if (lease) await lease.release();
      else await server.close();
      this.notices.pending.push({
        code: PROVIDER_SUSPENDED_NOTICE,
        message: PROVIDER_SUSPENDED_MESSAGE,
      });
    })();
    this.suspending = done;
    try {
      await done;
    } finally {
      if (this.suspending === done) this.suspending = undefined;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.cancelIdleClose();
    this.broker.cancelAll();
    this.mapper.endTurn({ type: "interrupted" });
    this.events.close();
    this.stream?.abort();
    this.stream = undefined;
    const lease = this.lease;
    const server = this.server;
    this.lease = undefined;
    this.server = undefined;
    if (lease) await lease.release();
    else await server?.close();
  }

  // ---------------------------------------------------------------- internals

  /**
   * Send the input by its route (§13): `/<name>` runs a command OpenCode listed, or attaches a
   * skill it listed; anything else is a prompt. A command OpenCode refuses comes back as the
   * turn's failure. Instructions not yet given wait for the next prompt (a command's text is
   * its arguments).
   */
  private async dispatch(
    server: OpenCodeServer,
    input: UserInput,
    route: OpenCodeRoute,
  ): Promise<TurnOutcome | undefined> {
    const path = `/api/session/${seg(this.sessionId())}`;
    const delays = this.config.databaseRetryDelaysMs;
    if (route.type === "command") {
      return retryOnDatabaseContention(() => runCommand(server.client, path, route, input), delays);
    }
    const instructed = this.withInstructions(input);
    const body = toPromptBody(instructed);
    // Instructions go before the text; notes about large attachments after it.
    const moved = instructed.text.length - input.text.length;
    // A queued prompt is not repeated: only a request OpenCode refused (the shared database
    // was busy, so nothing ran) is retried, with the same body, in this same session (#16).
    await retryOnDatabaseContention(
      () => server.client.post(`${path}/prompt`, withSkill(body, route, moved)),
      delays,
    );
    return undefined;
  }

  private sessionId(): string {
    const id = this.mapper.rootSession;
    if (!id) throw new ProviderSessionError("not_started", "OpenCode session is not started");
    return id;
  }

  private ensureServer(): Promise<OpenCodeServer> {
    if (this.server && !this.server.exited) return Promise.resolve(this.server);
    // Servers started together can race OpenCode's schema migration on its shared database;
    // the loser retries after a short wait, when the winner's migration is recorded (#16).
    this.starting ??= retryOnDatabaseContention(
      () => this.boot(),
      this.config.databaseRetryDelaysMs,
    ).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async boot(): Promise<OpenCodeServer> {
    // A suspension still closing the old server finishes first (#99).
    await this.suspending?.catch(() => undefined);
    // A new server has none of the old one's background shells.
    this.liveShells.clear();
    // The project's own config that the worktree lacks (git doesn't track it there), #643.
    const project = this.opts.projectDir
      ? readProjectConfig(this.opts.projectDir, { skipIn: this.opts.cwd })
      : undefined;
    for (const message of project?.warnings ?? []) this.notice("project_config_skipped", message);
    for (;;) {
      // A shared server holds no session's MCP servers in its process config: each session
      // registers its own at its directory once it is open (issue #170). An OpenCode without
      // that route gets a private server with them in its config instead.
      const mcpInConfig = this.config.mcpRuntime?.supported === false;
      const config = openCodeConfig({
        mcpServers: mcpInConfig ? this.opts.mcpServers : [],
        ...(this.config.pluginDir ? { pluginDir: this.config.pluginDir } : {}),
        routers: this.config.routers?.() ?? [],
      });
      // Only the settings that shape the server process decide sharing: a session's folder,
      // model, permissions and (when the runtime route exists) MCP servers stay its own.
      const key = openCodeServerKey({
        env: this.opts.env ?? {},
        config,
        projectConfig: project?.config ?? {},
        ...(this.config.requestTimeoutMs !== undefined
          ? { requestTimeoutMs: this.config.requestTimeoutMs }
          : {}),
      });
      const lease = await abortable(
        this.config.servers.acquire(
          key,
          this.config.executable,
          {
            cwd: tmpdir(),
            ...(this.opts.env ? { env: this.opts.env } : {}),
            config,
            ...(project?.config ? { projectConfig: project.config } : {}),
            ...(this.config.startTimeoutMs ? { startTimeoutMs: this.config.startTimeoutMs } : {}),
            ...(this.config.requestTimeoutMs !== undefined
              ? { requestTimeoutMs: this.config.requestTimeoutMs }
              : {}),
          },
          // Runtime MCP servers are keyed by folder on a shared server; keep same-folder
          // sessions with their own servers apart so neither takes the other's tools.
          !mcpInConfig && this.opts.mcpServers.length ? this.opts.cwd : undefined,
        ),
        this.config.signal,
        // A cancelled session's server keeps serving the others; its late lease is let go.
        (late) => void late.release(),
      );
      if (this.config.signal?.aborted) {
        await lease.release();
        throw abortReason(this.config.signal);
      }
      const server = lease.server;
      try {
        if (this.closed) throw new ProviderSessionError("closed", "Session is closed");
        this.server = server;
        this.lease = lease;
        server.onExit((code, stderr) => this.onExit(server, code, stderr));
        this.stream?.abort();
        const stream = new AbortController();
        this.stream = stream;
        await server.client.subscribe(
          (event) => this.onEvent(event),
          this.config.signal ? AbortSignal.any([stream.signal, this.config.signal]) : stream.signal,
          () => {
            // The event stream ended while the server runs: without events nothing can be
            // followed. Mark the server suspect (others on it keep their own streams) and
            // fail this session's turn; the next send gets a server and resumes.
            if (!this.closed && this.server === server) {
              this.onExit(server, null, "the event stream ended", true);
            }
          },
        );
        await this.openSession(server);
        if (!mcpInConfig && this.opts.mcpServers.length) {
          try {
            await registerSessionMcp(server.client, this.opts.cwd, this.opts.mcpServers);
          } catch (error) {
            if (
              !isMissingMcpRoute(error) ||
              !this.config.mcpRuntime ||
              this.config.mcpRuntime.supported === false
            ) {
              throw error;
            }
            this.config.mcpRuntime.supported = false;
            await this.detach(server, lease);
            continue;
          }
        }
        void this.loadMcpNames(server);
        void this.commands.refresh(server.client);
        // Idle from here until its first turn starts (or the next one ends).
        this.armIdleClose();
        return server;
      } catch (error) {
        // Detach first so the close is not read as a crash (`onExit` ignores a server that is
        // no longer ours); the next send starts a fresh one and resumes (#64).
        if (this.server === server) this.server = undefined;
        if (this.lease === lease) this.lease = undefined;
        this.stream = undefined;
        await lease.release();
        throw error;
      }
    }
  }

  /** Leave a server without ending the session, for a boot that retries on another one. */
  private async detach(server: OpenCodeServer, lease: OpenCodeServerLease): Promise<void> {
    if (this.server === server) this.server = undefined;
    if (this.lease === lease) this.lease = undefined;
    this.stream?.abort();
    this.stream = undefined;
    await lease.release();
  }

  /**
   * Resume the OpenCode session when there is one, else create it (`session-open.ts`). CodeDen's
   * role prompt is a session instruction, else it goes in front of the first prompt.
   */
  private async openSession(server: OpenCodeServer): Promise<void> {
    const opened = await openOrResume({
      client: server.client,
      resumeId: this.mapper.rootSession,
      directory: this.opts.cwd,
      models: this.models,
      systemPrompt: this.opts.systemPrompt,
      adopt: (id) => {
        this.mapper.rootSession = id;
      },
    });
    if (opened.notice) this.notice("resume_failed", opened.notice);
    if (opened.inlineInstructions) this.inlineInstructions = opened.inlineInstructions;
    this.mapper.currentModel = opened.model;
    this.events.push({
      type: "session.updated",
      resumeToken: opened.id,
      ...(opened.model ? { model: opened.model } : {}),
    });
  }

  private withInstructions(input: UserInput): UserInput {
    const text = this.inlineInstructions;
    if (!text) return input;
    this.inlineInstructions = undefined;
    return { ...input, text: `<instructions>\n${text}\n</instructions>\n\n${input.text}` };
  }

  /** Apply a `configure()` change: the session switches model (and variant) for good. */
  private async applyModelChange(server: OpenCodeServer): Promise<void> {
    const ref = await this.models.takeChange(server.client);
    if (!ref) return;
    await retryOnDatabaseContention(
      () => server.client.post(`/api/session/${seg(this.sessionId())}/model`, { model: ref }),
      this.config.databaseRetryDelaysMs,
    );
  }

  /** MCP servers the session can see, so their tools render as MCP calls. */
  private async loadMcpNames(server: OpenCodeServer): Promise<void> {
    const names = await mcpServerNames(server.client, this.opts.cwd);
    this.toolCtx.mcpServers = [...new Set([...this.toolCtx.mcpServers, ...names.map(mcpName)])];
  }

  private deps(): ApprovalDeps {
    return {
      client: () => this.server?.client,
      broker: this.broker,
      policy: this.policy,
      mapper: this.mapper,
      cwd: this.opts.cwd,
    };
  }

  private onEvent(event: OcEvent): void {
    if (event.type === "shell.created") {
      // Shell events name no session: its working folder says whose it is. Without one, keep
      // the server for every session rather than close it under a running shell.
      if (this.ownsDirectory(event.data.info.cwd)) this.liveShells.add(event.data.info.id);
      return;
    }
    if (event.type === "shell.exited") {
      this.liveShells.delete(event.data.id);
      return;
    }
    // One server serves many sessions, so everything else is filtered to this session (and
    // its subagent sessions) before it reaches the mapper or the approval handling: another
    // session's permission request must never be answered with this session's policy.
    if (!this.ownsEvent(event)) return;
    if (event.type === "permission.asked") {
      void handlePermission(event.data, this.deps());
      return;
    }
    if (event.type === "form.created") {
      void handleForm(event.data.form, this.deps());
      return;
    }
    if (event.type === "command.updated" || event.type === "skill.updated") {
      if (event.location?.directory && !this.ownsDirectory(event.location.directory)) return;
      if (this.server) this.commands.updated(this.server.client);
      return;
    }
    this.mapper.handle(event);
  }

  /** Whether an event belongs to this session or its subagents (a shared server sends all). */
  private ownsEvent(event: OcEvent): boolean {
    if (event.type === "session.created") {
      return !!event.data.parentID && this.mapper.ownsSession(event.data.parentID);
    }
    const session = (event as { data?: { sessionID?: unknown } }).data?.sessionID;
    return typeof session !== "string" || this.mapper.ownsSession(session);
  }

  /** Whether a folder is this session's working folder (or inside it). */
  private ownsDirectory(directory: string | undefined): boolean {
    if (!directory) return true;
    const relative = path.relative(path.resolve(this.opts.cwd), path.resolve(directory));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  }

  /** A warning for the next turn, once per session for a given message. */
  private notice(code: string, message: string): void {
    if (this.notices.shown.has(message)) return;
    this.notices.shown.add(message);
    this.notices.pending.push({ code, message });
  }

  private flushNotice(): void {
    const turnId = this.mapper.currentTurnId;
    if (!turnId) return;
    for (const notice of this.notices.pending.splice(0)) {
      this.events.push(noticeEvent(this.mapper.rootThreadId, turnId, notice));
    }
  }

  // ------------------------------------------------------------- idle close

  /** Whether closing the server now would cut off work (a turn, a starting server, an open
   * approval or question, a running background shell, or items still in progress). */
  private get busy(): boolean {
    return (
      this.closed ||
      !!this.starting ||
      this.turnPending ||
      !!this.mapper.currentTurnId ||
      this.broker.size > 0 ||
      this.liveShells.size > 0 ||
      this.mapper.hasOpenWork
    );
  }

  /** (Re)start the idle countdown; a no-op without a live server (`0` keeps it for ever). */
  private armIdleClose(): void {
    this.cancelIdleClose();
    if (this.closed || !this.server || this.server.exited) return;
    const ms = this.config.idleTimeoutMs ?? this.opts.idleSuspendMs ?? OPENCODE_IDLE_CLOSE_MS;
    if (ms <= 0) return;
    const timer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.closeIdleServer();
    }, ms);
    timer.unref();
    this.idleTimer = timer;
  }

  private cancelIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /**
   * Drop a server that stopped answering (a transport failure, #64): detach and close it so
   * the next send starts a fresh one and resumes the same OpenCode session. Never while work
   * is on it — the same guard as the idle close (#4): a running turn, an open approval or
   * question, a background shell or items still in progress keep the server, wedged or not.
   * An HTTP answer (a model-level 4xx) is not a transport failure and never drops it.
   */
  private dropWedgedServer(server: OpenCodeServer, error: unknown): void {
    if (!isOpenCodeTransportFailure(error)) return;
    if (this.closed || this.server !== server || this.busy) return;
    const lease = this.lease;
    this.server = undefined;
    this.lease = undefined;
    this.liveShells.clear();
    this.stream?.abort();
    this.stream = undefined;
    this.cancelIdleClose();
    // Marked suspect, not killed: other sessions on the server finish their work, while new
    // sends start a fresh server (issue #170). With no other session left it closes now.
    if (lease) void lease.release({ suspect: true });
    else void server.close();
  }

  /**
   * Close the server after an idle spell. The resume token is already known (it is set when the
   * OpenCode session opens, and reported in `session.updated`), so the next `send()` starts a
   * new server and resumes the same session — history, model and permissions included. Detaching
   * the server first keeps its exit from being read as a crash; closing it ends its stdin, so it
   * (and its MCP children) never outlive the close even if this process then dies.
   */
  private async closeIdleServer(): Promise<void> {
    try {
      await this.suspend();
    } catch {
      // Work started without going through send() (a late execution, a background shell):
      // check again after another spell instead of closing underneath it.
      this.armIdleClose();
    }
  }

  private onExit(
    server: OpenCodeServer,
    code: number | null,
    stderr: string,
    suspect = false,
  ): void {
    if (this.closed || server !== this.server) return;
    const lease = this.lease;
    this.server = undefined;
    this.lease = undefined;
    this.cancelIdleClose();
    this.liveShells.clear();
    this.stream?.abort();
    this.stream = undefined;
    this.broker.cancelAll();
    this.mapper.endTurn({
      type: "failed",
      code: "provider_exited",
      // The next message starts a new server and resumes the session.
      kind: "transient",
      message: suspect
        ? "opencode event stream ended"
        : `opencode serve exited (code ${code ?? "unknown"})`,
      ...(stderr ? { detail: stderr.slice(-2000) } : {}),
    });
    this.turnPending = false;
    void lease?.release(suspect ? { suspect: true } : undefined);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Aborted while starting OpenCode");
}

/**
 * `promise`, or a rejection as soon as `signal` aborts. The promise keeps running (a shared
 * server start belongs to every session waiting on it): `onLate` gets its value if it still
 * succeeds, so a cancelled session can let go of the lease it no longer needs.
 */
function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onLate: (value: T) => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.then(onLate, () => {});
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.then(onLate, () => {});
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
