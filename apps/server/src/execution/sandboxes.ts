import { createHash, randomBytes } from "node:crypto";
import type { Settings } from "@codeden/contracts";
import {
  type BackendStatus,
  CODEDEN_VERSION,
  type Project,
  type ProjectExecutionBackend,
  type ProviderInfo,
  type Role,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  sandboxRefFor,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { Db } from "../db/client";
import { findRunnerByRunnerId, listRunnerRecords } from "../events/runner-projection";
import type { RunnerHub } from "../runner/hub";
import { errorMessage, ServiceError } from "../services/errors";
import type { RunnerPort } from "../services/runner-port";
import { BackendError, type ExecutionBackend } from "./backend";
import { checkClone, deletedMessage, keptOutcome } from "./clone-check";
import { SANDBOX_HOME } from "./docker/args";
import { RunnerLimits, remoteEnv } from "./limits";
import { BOX_HOME } from "./upstash";

/** What sandboxes need of the runner hub: adding, finding and removing their runners. */
export type SandboxHub = Pick<RunnerHub, "add" | "remove" | "client" | "forRunnerId">;

export interface SandboxServiceDeps {
  db: Db;
  hub: SandboxHub;
  /** The Docker backend; absent where it can't be offered at all. */
  docker?: ExecutionBackend;
  box?: ExecutionBackend;
  settings?: () => Settings["worktrees"];
  home?: string;
  /** Load the Fake provider in sandboxes' runners (when the server has it on). */
  fake: boolean;
  /** CPU and memory per sandbox (default `DEFAULT_SANDBOX_LIMITS`). */
  limits?: { cpus: number; memoryMb: number };
  /** How long a new sandbox's runner may take to answer (default 2 minutes). */
  connectTimeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * Sandboxes without a backend (a server whose services were made without a runner hub): every
 * project runs locally, and nothing is added to a hub.
 */
export function noSandboxes(db: Db, runner: RunnerPort): SandboxService {
  const hub: SandboxHub = {
    add: () => {
      throw new Error("No runner hub for sandboxes");
    },
    remove: async () => undefined,
    client: () => undefined,
    forRunnerId: () => runner,
  };
  return new SandboxService({ db, hub, fake: false });
}

/** Each sandbox's CPU and memory until they are settings (`docs/remote-runners.md` §16). */
export const DEFAULT_SANDBOX_LIMITS = { cpus: 2, memoryMb: 4096 };

/** A sandbox may only receive credentials explicitly delegated by the operator. */
export const CREDENTIALS_UNAVAILABLE =
  "Configure credentials and install the provider on the sandbox runner";

const NOT_GITHUB = "Sandbox runners need a GitHub project to clone the repository";

/** Poll until `done` or the deadline; true when `done` came true. */
async function waitFor(done: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BackendError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Placement and lifecycle of one isolated runner per task. */
export class SandboxService {
  /** Settles once the sandboxes from before a server restart are linked again (`reattach`). */
  reattached: Promise<void> = Promise.resolve();

  readonly limits: RunnerLimits;
  constructor(private readonly deps: SandboxServiceDeps) {
    this.limits = new RunnerLimits(deps.settings, deps.home);
  }
  private backend(id: string) {
    return id === "upstash-box" ? this.deps.box : this.deps.docker;
  }
  target(project: Project | null) {
    const policy = this.deps.settings?.().remoteOnly ?? "off";
    return policy !== "off" ? policy : (project?.execution.backend ?? "local");
  }
  assertPlacement(s: Session) {
    const required = this.deps.settings?.().remoteOnly ?? "off";
    if (required === "off") return;
    if ((s.runnerId && this.recordFor(s)?.backend !== required) || (!s.runnerId && s.worktreePath))
      throw new ServiceError(
        409,
        "runner_required",
        `This conversation belongs to a different runner. Start a new task on ${required}.`,
      );
  }
  async inventory() {
    const unknown: string[] = [];
    const records = listRunnerRecords(this.deps.db).filter((r) => r.state !== "deleted");
    for (const backend of [this.deps.docker, this.deps.box]) {
      if (!backend) continue;
      for (const item of await backend.list().catch(() => [])) {
        if (!records.some((r) => r.backend === backend.id && r.sandboxRef === item.container))
          unknown.push(`${backend.id} · ${item.container}`);
      }
    }
    return { unknown, usage: this.limits.usage() };
  }
  async power(session: Session, wake: boolean) {
    const record = this.recordFor(session);
    const backend = record && this.backend(record.backend);
    if (!record || !backend || !record.sandboxRef || record.sessionId !== session.id)
      throw new BackendError("No owned runner available");
    const ref = sandboxRefFor(record.sandboxRef, record.backend);
    if (wake) {
      if (this.deps.hub.client(record.id)?.status.state === "connected") return;
      await this.limits.admit(backend.id, listRunnerRecords(this.deps.db), false, async () => {
        const state = await backend.state(ref);
        if (state === "exited") await backend.start(ref);
        else if (state !== "running") throw new BackendError("Runner is missing or unavailable");
        this.limits.record(record.id, backend.id, true);
        await this.deps.hub.remove(record.id);
        const client = this.addRunner(backend, record.id, ref, record);
        await withTimeout(
          client.start(),
          this.deps.connectTimeoutMs ?? 120000,
          "Runner did not answer",
        );
        if (client.status.runnerId !== session.runnerId)
          throw new BackendError("Runner identity changed");
        await waitFor(() => client.mcpProxyUrl !== null, 15000);
      });
    } else {
      const port = this.deps.hub.forRunnerId(session.runnerId as string);
      if (
        !port.isConnected() ||
        (
          await port.request({
            name: "workspace.busy",
            path: session.cwd,
            sessionIds: [session.id],
          })
        ).busy
      )
        throw new BackendError("Runner is busy or unavailable");
      await this.deps.hub.remove(record.id);
      try {
        await backend.stop(ref);
      } catch (error) {
        void this.addRunner(backend, record.id, ref, record)
          .start()
          .catch(() => {});
        throw error;
      }
      this.limits.record(record.id, backend.id, false);
    }
  }

  /** Every backend and whether it can be used now; for `project`, also whether it may. */
  async statuses(project?: Project, opts: { refresh?: boolean } = {}): Promise<BackendStatus[]> {
    const local: BackendStatus = {
      backend: "local",
      available: true,
      code: "ok",
      version: null,
      reason: null,
      fix: null,
    };
    return [
      local,
      await this.dockerStatus(project, opts),
      ...(this.deps.box ? [await this.dockerStatus(project, opts, "upstash-box")] : []),
    ];
  }

  private async dockerStatus(
    project?: Project,
    opts: { refresh?: boolean } = {},
    kind: ProjectExecutionBackend = "docker",
  ): Promise<BackendStatus> {
    const docker = this.backend(kind);
    if (!docker) {
      return {
        backend: kind,
        available: false,
        code: "detect_failed",
        version: null,
        reason: "Docker sandboxes are not available in this copy of CodeDen",
        fix: null,
      };
    }
    const status = await docker.detect(opts).catch(
      (error: unknown): BackendStatus => ({
        backend: kind,
        available: false,
        code: "detect_failed",
        version: null,
        reason: `Docker could not be checked: ${errorMessage(error)}`,
        fix: null,
      }),
    );
    if (status.available && project && project.kind !== "github") {
      return { ...status, available: false, code: "unsupported_project", reason: NOT_GITHUB };
    }
    return status;
  }

  /** Refuse switching `project` to `backend` when it can't use it, with the reason (PATCH). */
  async assertUsable(project: Project, backend: ProjectExecutionBackend): Promise<void> {
    if (backend === "local" || project.execution.backend === backend) return;
    const status = await this.dockerStatus(project, { refresh: true }, backend);
    if (!status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(400, "backend_unavailable", reason || "Docker isn't available");
    }
  }

  /** Whether a session of `role` in `project` would run in a sandbox. */
  private sandboxed(role: Role, project: Project | null): boolean {
    return (
      this.target(project) !== "local" &&
      (role === "agent" || (this.deps.settings?.().remoteOnly !== "off" && !!this.deps.settings))
    );
  }

  /** Refuse incompatible project and provider configurations before provisioning. */
  assertStartable(role: Role, project: Project | null, provider: ProviderInfo | undefined): void {
    if (!this.sandboxed(role, project)) return;
    if (project && project.kind !== "github")
      throw new ServiceError(400, "backend_unavailable", NOT_GITHUB);
    if (provider && !provider.capabilities.credentialFree && !remoteEnv(provider.id)) {
      throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
    }
  }

  /** Placement is decided before an agent or role can start. */
  wants(session: Session, project: Project | null, opts: { fork?: boolean } = {}): boolean {
    this.assertPlacement(session);
    if (opts.fork && this.sandboxed(session.role, project))
      throw new ServiceError(409, "runner_required", "Start a new task for this runner");
    return this.sandboxed(session.role, project) && !session.runnerId;
  }

  /**
   * Make the session's sandbox and connect to its runner: check Docker, build the image if
   * needed, start a container, link to it and wait for the runner's handshake and MCP proxy.
   * Returns the runner's journal id, for `sessions.runnerId`. On failure, what was made is
   * removed and the error says what went wrong. `home` is the session's provider as the home
   * runner loaded it; unknown there, the sandbox's own runner decides.
   */
  async place(
    session: Session,
    project: Project | null,
    home: Pick<ProviderInfo, "capabilities"> | undefined,
  ): Promise<string> {
    const target = this.target(project);
    const existing = listRunnerRecords(this.deps.db).some(
      (r) => r.sessionId === session.id && r.state !== "deleted" && !r.home,
    );
    if (existing)
      throw new ServiceError(
        409,
        "runner_exists",
        "Reconcile the existing runner for this task before starting another.",
      );
    return this.limits.admit(target, listRunnerRecords(this.deps.db), true, async () => {
      const docker = this.backend(target);
      const status = await this.dockerStatus(project ?? undefined, {}, target);
      if (!docker || !status.available) {
        const reason = [status.reason, status.fix].filter(Boolean).join(". ");
        throw new ServiceError(503, "backend_unavailable", reason || "Docker isn't available");
      }
      if (home && !home.capabilities.credentialFree && !remoteEnv(session.provider)) {
        throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
      }
      const { image } = await docker.prepare((line) => this.deps.log?.(`docker: ${line}`));
      const limits = this.deps.limits ?? DEFAULT_SANDBOX_LIMITS;
      const recordId =
        target === "upstash-box"
          ? createHash("sha256").update(session.id).digest("hex").slice(0, 24)
          : `${session.id.slice(0, 8)}-${randomBytes(3).toString("hex")}`;
      const ref = await docker.provision({
        recordId,
        sessionId: session.id,
        projectId: project?.id ?? session.id,
        image,
        cpus: limits.cpus,
        memoryMb: limits.memoryMb,
        fake: this.deps.fake,
      });
      try {
        this.limits.record(recordId, target, true);
        const { runnerId, providers } = await this.connect(docker, recordId, ref, session, project);
        if (!providers.includes(session.provider)) {
          throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
        }
        return runnerId;
      } catch (error) {
        await this.deps.hub.remove(recordId, { deleted: true }).catch(() => undefined);
        await docker.remove(ref).catch(() => undefined);
        this.limits.record(recordId, target, false);
        throw error;
      }
    });
  }

  /** Add the sandbox's runner to the hub and wait until it is connected and configured. */
  private async connect(
    docker: ExecutionBackend,
    recordId: string,
    ref: SandboxRef,
    session: Pick<Session, "id">,
    project: Pick<Project, "id"> | null,
  ): Promise<{ runnerId: string; providers: string[] }> {
    const client = this.addRunner(docker, recordId, ref, {
      sessionId: session.id,
      projectId: project?.id ?? null,
      imageVersion: CODEDEN_VERSION,
    });
    const ms = this.deps.connectTimeoutMs ?? (docker.id === "upstash-box" ? 300000 : 120_000);
    await withTimeout(
      client.start(),
      ms,
      `The runner in ${ref.container} did not answer within ${Math.round(ms / 1000)} s`,
    );
    const runnerId = client.status.runnerId;
    if (!runnerId) throw new BackendError(`The runner in ${ref.container} reported no id`);
    // The MCP proxy is configured right after the handshake; the session's tools need it.
    await waitFor(() => client.mcpProxyUrl !== null, 15_000);
    return { runnerId, providers: client.status.providers.map((p) => p.id) };
  }

  private addRunner(
    docker: ExecutionBackend,
    recordId: string,
    ref: SandboxRef,
    owner: { sessionId: string | null; projectId: string | null; imageVersion: string | null },
  ) {
    return this.deps.hub.add({
      id: recordId,
      backend: docker.id,
      link: docker.openLink(ref),
      // Reached only through the link: there is no lock file on this machine to find.
      dir: docker.id === "upstash-box" ? BOX_HOME : SANDBOX_HOME,
      lockFile: `${SANDBOX_HOME}/runner/runner.json`,
      launch: null,
      sandboxRef: ref.container,
      projectId: owner.projectId,
      sessionId: owner.sessionId,
      imageVersion: owner.imageVersion,
    });
  }

  /**
   * After a server restart: link again to every sandbox that wasn't deleted, starting its
   * container first when it had stopped. Sessions then continue in the same container and the
   * client resumes the runner's journal from its ack position. A container that is gone marks
   * its runner deleted, so its sessions fail naming it.
   */
  reattach(): Promise<void> {
    this.reattached = this.reattachAll().catch((error: unknown) =>
      this.deps.log?.(`sandboxes: reattach failed: ${errorMessage(error)}`),
    );
    return this.reattached;
  }

  private async reattachAll(): Promise<void> {
    const records = listRunnerRecords(this.deps.db).filter(
      (r) => r.backend !== "local" && r.state !== "deleted" && r.sandboxRef,
    );
    for (const record of records) {
      if (this.deps.hub.client(record.id) || this.limits.paused(record.id)) continue;
      const docker = this.backend(record.backend);
      if (!docker) {
        this.deps.log?.(`sandboxes: ${record.id} needs Docker, which this copy can't drive`);
        continue;
      }
      const ref = sandboxRefFor(record.sandboxRef as string, record.backend);
      try {
        const state = await docker.state(ref);
        if (state === null) {
          this.deps.log?.(`sandboxes: ${ref.container} is gone; runner ${record.id} deleted`);
          await this.deps.hub.remove(record.id, { deleted: true });
          continue;
        }
        if (state === "exited") {
          if (docker.id === "upstash-box") {
            this.limits.record(record.id, docker.id, false);
            continue;
          }
          await docker.start(ref);
        }
      } catch (error) {
        // Docker isn't reachable now: link anyway, the client retries until it is.
        this.deps.log?.(`sandboxes: checking ${ref.container}: ${errorMessage(error)}`);
      }
      const client = this.addRunner(docker, record.id, ref, record);
      client
        .start()
        .catch((error: unknown) =>
          this.deps.log?.(`sandboxes: ${record.id}: ${errorMessage(error)}`),
        );
    }
  }

  /** The live sandbox runner record of a session, if it runs in one. */
  recordFor(session: Pick<Session, "runnerId">): RunnerRecord | undefined {
    if (!session.runnerId) return undefined;
    const record = findRunnerByRunnerId(this.deps.db, session.runnerId);
    if (!record || record.home || record.backend === "local" || record.state === "deleted") {
      return undefined;
    }
    return record.sandboxRef ? record : undefined;
  }

  /**
   * Remove an archived session's sandbox: its container and volume, with the clone in it. The
   * clone is the only copy of what it hasn't pushed (#337), so uncommitted changes, unpushed
   * commits and stashes keep the sandbox unless `force`, and so does a clone that can't be
   * checked: a stopped container is started to check it, and if that fails nothing is deleted.
   * A forced removal says what it deleted. Null when the session has no sandbox.
   */
  async release(
    session: Session,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome | null> {
    const record = this.recordFor(session);
    if (!record) return null;
    const docker = this.backend(record.backend);
    if (!opts.force && this.limits.paused(record.id))
      return { status: "failed", message: "Resume the runner to verify its clone before removal" };
    if (!docker) {
      return { status: "failed", message: "Docker sandboxes can't be removed by this copy" };
    }
    const ref = sandboxRefFor(record.sandboxRef as string, record.backend);
    if (!opts.force && record.backend === "upstash-box")
      return {
        status: "failed",
        message:
          "The Box disk is retained until an independent recovery source has been verified. Pause it in Storage & runners.",
      };
    const check = await checkClone({
      runner: this.deps.hub.forRunnerId(session.runnerId as string),
      docker,
      ref,
      cwd: session.cwd,
      // Forced: what is connected is checked, to say what is deleted; nothing is started for it.
      wakeMs: opts.force ? 0 : (this.deps.connectTimeoutMs ?? 120_000),
    });
    if (!opts.force) {
      const kept = keptOutcome(check);
      if (kept) {
        this.deps.log?.(
          `sandboxes: kept ${ref.container} of session ${session.id}: ${kept.message}`,
        );
        return kept;
      }
    }
    try {
      await this.deps.hub.remove(record.id);
      await docker.remove(ref);
    } catch (error) {
      return { status: "failed", message: errorMessage(error) };
    }
    await this.deps.hub.remove(record.id, { deleted: true });
    this.limits.record(record.id, record.backend, false);
    const deleted = deletedMessage(check);
    this.deps.log?.(
      `sandboxes: removed ${ref.container} with session ${session.id}${deleted ? ` (${deleted})` : ""}`,
    );
    return {
      status: "removed",
      message: deleted,
      ...(check.kind === "work" ? { unpushed: check.work } : {}),
    };
  }
}
