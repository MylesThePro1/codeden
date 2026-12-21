import { randomUUID } from "node:crypto";
import type {
  HandoffSessionRequest,
  Project,
  ProviderInfo,
  Session,
  UserInput,
} from "@codeden/contracts";
import { badRequest, conflict, type ServiceError } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { supportedSpeed } from "../providers/model-speed";
import { type RunnerPort, toServiceError } from "../runner-port";
import { freezeAppTest } from "./checks";
import type { ForkStart } from "./fork";
import { inheritedStarter } from "./origin";
import type { SessionRepo, StoredStartMeta } from "./repo";
import { requireGitRepo } from "./start-workspace";

/**
 * What a handoff and a review share: both continue a source session in a new one, on a branch
 * made from the source's with its latest checkpoint restored, opened by a brief. What differs
 * (permissions, plan mode, PR watch, checks, the brief itself, the trust gates) stays in
 * `handoff.ts` and `review.ts`.
 */

export const BUSY = new Set(["running", "waiting"]);
export const NOT_STARTED = new Set(["created", "queued", "starting"]);
export const TITLE_MAX = 200;
/** Writing a checkpoint stages the whole worktree; a big one can take a while. */
export const SETTLE_TIMEOUT_MS = 120_000;

/**
 * A new session that continues another one, ready to be created and launched. Its first
 * message, the brief from CodeDen, is `meta.handoffBrief`: the launcher sends it.
 */
export interface ContinuationPlan {
  session: Session;
  meta: StoredStartMeta;
  start: ForkStart;
}

export interface ContinuationDeps {
  repo: SessionRepo;
  projects: ProjectService;
  /** The source's runner: it holds the source's checkpoints, and the new session runs there. */
  runner: RunnerPort;
}

/** The fields a handoff and a review request share. */
export type ContinuationRequest = Pick<
  HandoffSessionRequest,
  "provider" | "model" | "effort" | "speed" | "title"
>;

export function providerName(runner: RunnerPort, id: string): string {
  return runner.providers().find((p) => p.id === id)?.displayName ?? id;
}

export function lastReply(repo: SessionRepo, session: Session): string | null {
  const replies = repo.rootItems(session, ["assistant_message"], 5);
  for (const item of replies.reverse()) {
    if (item.kind === "assistant_message" && item.text.trim()) return item.text;
  }
  return null;
}

/** The source's latest settled checkpoint, or null when it has none. */
export async function latestCheckpoint(
  runner: RunnerPort,
  project: Project,
  source: Session,
): Promise<number | null> {
  const { checkpoints } = await runner
    .request(
      { name: "checkpoint.list", cwd: project.path, sessionId: source.id, settled: true },
      SETTLE_TIMEOUT_MS,
    )
    .catch((error: unknown) => {
      throw toServiceError(error);
    });
  return checkpoints.at(-1)?.index ?? null;
}

/**
 * The source read again after the checkpoint and brief work: a turn that started meanwhile,
 * even one that has already finished, would make them disagree, so it fails the continuation
 * (409 `source_changed`) and nothing is created.
 */
export function recheckSource(
  repo: SessionRepo,
  sourceId: string,
  turns: number,
  blocker: (source: Session, turns: number) => ServiceError | null,
  changed: string,
): Session {
  const now = repo.get(sourceId);
  const late = blocker(now, repo.turnCount(sourceId));
  if (late) throw late;
  if (repo.turnCount(sourceId) !== turns) throw conflict(changed, "source_changed");
  return now;
}

/** The source's project, unless it is archived. */
export function sourceProject(
  projects: ProjectService,
  source: Session,
  unsupported: string,
  code: string,
): Project {
  if (!source.projectId) throw badRequest(unsupported, code);
  const project = projects.get(source.projectId);
  if (project.archivedAt) throw badRequest("The project is archived", "project_archived");
  requireGitRepo(project);
  return project;
}

export interface ContinuationSessionInput {
  source: Session;
  project: Project;
  target: ProviderInfo;
  checkpoint: number | null;
  request: ContinuationRequest;
  kind: "handoff" | "review";
  workKey: string;
  title: string;
  autonomy: Session["autonomy"];
  planMode: boolean;
  prWatch: boolean;
  largeContext?: boolean;
  checks: Session["checks"];
}

/**
 * The new session's record: the source's project, purpose, scope and issue, started by the
 * user on `target`, with the model and effort asked for (else the source's on the same
 * provider, else the provider's defaults). `forkedFrom` links it to the source and records who
 * started the source's work when it wasn't the user (`inheritedStarter`), so it is trusted no
 * more than the source.
 */
export function continuationSession(input: ContinuationSessionInput): Session {
  const { source, project, target, checkpoint, request } = input;
  const same = target.id === source.provider;
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    projectId: project.id,
    role: "agent",
    parentSessionId: null,
    startedBy: { kind: "user" },
    purpose: source.purpose,
    workKey: input.workKey,
    scope: source.scope,
    progress: null,
    title: input.title,
    provider: target.id,
    model: request.model ?? (same ? source.model : null),
    effort: request.effort ?? (same ? source.effort : null),
    speed: supportedSpeed(
      target,
      request.model ?? (same ? source.model : null),
      request.speed !== undefined
        ? request.speed
        : same && (!request.model || request.model === source.model)
          ? source.speed
          : null,
    ),
    autonomy: input.autonomy,
    planMode: input.planMode,
    prWatch: input.prWatch,
    ...(input.largeContext ? { largeContext: true } : {}),
    checks: input.checks,
    appTest: freezeAppTest(project.path, "agent"),
    status: "starting",
    cwd: project.path,
    worktreePath: null,
    branch: null,
    baseBranch: null,
    issue: source.issue,
    pr: null,
    resumeToken: null,
    // The source's checkpoint lives on its runner: the new session runs there.
    runnerId: source.runnerId,
    automationRunId: null,
    rootThreadId: null,
    forkedFrom: {
      sessionId: source.id,
      checkpoint,
      kind: input.kind,
      ...inheritedStarter(source),
    },
    createdAt: now,
    updatedAt: now,
    endedAt: null,
  };
}

/** The new session's worktree: a new branch from the source's, with `checkpoint` restored. */
export function continuationStart(
  source: Session,
  project: Project,
  checkpoint: number | null,
): ForkStart {
  return {
    workspace: { mode: "worktree", baseRef: source.branch ?? undefined, fetch: false },
    fork: {
      baseBranch: source.baseBranch ?? project.defaultBranch ?? null,
      ...(checkpoint === null
        ? {}
        : { restoreCheckpoint: { sessionId: source.id, index: checkpoint } }),
    },
  };
}

/** The plan kept with the start metadata until the worktree exists, then delivered. */
export function continuationPlan(
  session: Session,
  start: ForkStart,
  brief: string,
): ContinuationPlan {
  const input: UserInput = { text: brief, attachments: [], from: "codeden" };
  return {
    session,
    start,
    meta: {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
      forkStart: start,
      // Kept until a start delivers it, so a first start that fails doesn't lose it.
      handoffBrief: input,
    },
  };
}
