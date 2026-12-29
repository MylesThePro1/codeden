import {
  FactoryClaimPath,
  type FactoryItem,
  isFactorySession,
  type PathClaim,
  type PathClaimOverlap,
  type PathClaimReason,
  pathKey,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import { ServiceError } from "./errors";
import { itemPaths, namedPaths } from "./factory/item-paths";
import { pathsOverlap } from "./sessions/conflicts";

export interface PathClaimSyncOptions {
  claimReason?: PathClaimReason;
  releaseReason?: PathClaimReason;
}

export interface SessionPathClaimUpdate {
  paths: string[];
  claims: PathClaim[];
}

/** Issue text used to infer paths for a session started on an issue. */
export type IssueText = (projectId: string, issueNumber: number) => string | undefined;

/**
 * Live path ownership. Events are audit history; only current items/sessions rebuild this set.
 * Factory item claims carry an `itemId`; session-owned claims leave it out.
 */
export class PathClaims {
  private readonly live = new Map<string, PathClaim>();

  constructor(
    private readonly events: EventStore,
    private readonly issueText?: IssueText,
  ) {}

  list(projectId?: string): PathClaim[] {
    return [...this.live.values()]
      .filter((claim) => projectId === undefined || claim.projectId === projectId)
      .sort(
        (a, b) =>
          a.projectId.localeCompare(b.projectId) ||
          a.path.localeCompare(b.path) ||
          (a.itemId ?? "").localeCompare(b.itemId ?? "") ||
          a.sessionId.localeCompare(b.sessionId),
      );
  }

  /** Reconcile one item's desired claims against the current in-memory set. */
  syncItem(
    item: FactoryItem,
    isLiveSession: (sessionId: string) => boolean,
    options: PathClaimSyncOptions = {},
  ): void {
    const merged =
      item.stage === "merged" || item.stage === "watching" || item.pr?.state === "merged";
    const sessionId = item.builderSessionId;
    const canClaim = !merged && !!sessionId && isLiveSession(sessionId);
    if (!canClaim || !sessionId) {
      this.releaseItem(
        item.id,
        merged ? "pr_merged" : (options.releaseReason ?? "session_stopped"),
      );
      return;
    }

    const desired = pathsForItem(item);
    const existing = this.list().filter((claim) => claim.itemId === item.id);
    this.syncClaims(item.projectId, item.id, sessionId, desired, existing, options);
  }

  /** Reconcile one session's desired claims against the current in-memory set. */
  syncSession(session: Session, options: PathClaimSyncOptions = {}): void {
    // Agent-owned claims are managed by the `claim_paths` tool, not by the session's desired paths.
    const existing = this.list().filter(
      (claim) =>
        claim.itemId === undefined && claim.sessionId === session.id && claim.source !== "agent",
    );
    const canClaim = sessionClaimLive(session);
    if (!canClaim || !session.projectId) {
      this.releaseClaims(existing, options.releaseReason ?? "session_finished");
      return;
    }
    this.syncClaims(
      session.projectId,
      undefined,
      session.id,
      this.pathsForSession(session),
      existing,
      options,
    );
  }

  /** Claim paths explicitly for one agent session, separate from factory item claims. */
  claimSessionPaths(
    projectId: string,
    sessionId: string,
    paths: readonly string[],
  ): SessionPathClaimUpdate {
    const normalized = normalizeClaimPaths(paths);
    for (const path of normalized) {
      this.claim(
        {
          projectId,
          sessionId,
          path,
          source: "agent",
          claimedAt: new Date().toISOString(),
        },
        "agent_updated",
      );
    }
    return { paths: normalized, claims: this.agentClaims(projectId, sessionId) };
  }

  /** Release one agent session's matching agent-owned claims; factory claims stay intact. */
  releaseSessionPaths(
    projectId: string,
    sessionId: string,
    paths: readonly string[],
  ): SessionPathClaimUpdate {
    const normalized = normalizeClaimPaths(paths);
    const wanted = new Set(normalized.map(claimPathKey));
    for (const claim of this.list(projectId)) {
      if (claim.sessionId !== sessionId || claim.source !== "agent") continue;
      if (wanted.has(claimPathKey(claim.path))) this.release(claim, "agent_updated");
    }
    return { paths: normalized, claims: this.agentClaims(projectId, sessionId) };
  }

  private agentClaims(projectId: string, sessionId: string): PathClaim[] {
    return this.list(projectId).filter(
      (claim) => claim.sessionId === sessionId && claim.source === "agent",
    );
  }

  private syncClaims(
    projectId: string,
    itemId: string | undefined,
    sessionId: string,
    desired: Array<{ path: string; source: "inferred" | "explicit" }>,
    existing: PathClaim[],
    options: PathClaimSyncOptions,
  ): void {
    const wantedByKey = new Map(desired.map((path) => [claimPathKey(path.path), path]));
    for (const claim of existing) {
      const wanted = wantedByKey.get(claimPathKey(claim.path));
      if (!wanted || claim.sessionId !== sessionId || claim.source !== wanted.source) {
        this.release(claim, options.releaseReason ?? "paths_updated");
      } else {
        wantedByKey.delete(claimPathKey(wanted.path));
      }
    }

    for (const wanted of wantedByKey.values()) {
      this.claim(
        {
          projectId,
          ...(itemId ? { itemId } : {}),
          sessionId,
          path: wanted.path,
          source: wanted.source,
          claimedAt: new Date().toISOString(),
        },
        options.claimReason ?? "work_started",
      );
    }
  }

  /** Candidate path claims for a session start request, before the session row is created. */
  pathsForStart(input: {
    projectId: string | null;
    paths?: string[];
    issue?: { number: number; title?: string } | null;
  }): Array<{ path: string; source: "inferred" | "explicit" }> {
    if (!input.projectId) return [];
    return normalizePaths(input.paths ?? [], this.issueTextFor(input.projectId, input.issue));
  }

  /** Candidate path claims for an existing session. */
  pathsForSession(session: Pick<Session, "projectId" | "scope" | "issue">): Array<{
    path: string;
    source: "inferred" | "explicit";
  }> {
    if (!session.projectId) return [];
    return normalizePaths(
      session.scope.paths ?? [],
      this.issueTextFor(session.projectId, session.issue),
    );
  }

  /**
   * Live claims overlapping any of these paths, grouped by holder session. `exclude` leaves out
   * the starting session and queued peers that must not block one another.
   */
  overlaps(
    projectId: string,
    paths: readonly string[],
    exclude: ReadonlySet<string> = new Set(),
  ): PathClaimOverlap[] {
    const candidates = paths
      .map((path) => FactoryClaimPath.safeParse(path))
      .flatMap((parsed) => (parsed.success ? [parsed.data] : []));
    if (candidates.length === 0) return [];
    const shared = new Map<string, Set<string>>();
    for (const claim of this.list(projectId)) {
      if (exclude.has(claim.sessionId)) continue;
      for (const candidate of candidates) {
        if (!pathsOverlap(claim.path, candidate)) continue;
        const set = shared.get(claim.sessionId) ?? new Set<string>();
        set.add(candidate);
        shared.set(claim.sessionId, set);
      }
    }
    return [...shared.entries()]
      .map(([sessionId, found]) => ({ sessionId, paths: [...found].sort() }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  }

  releaseSession(sessionId: string, reason: PathClaimReason): void {
    for (const claim of this.list()) if (claim.sessionId === sessionId) this.release(claim, reason);
  }

  /** Release only session-owned claims; factory item claims keep their own lifecycle. */
  releaseSessionOwned(sessionId: string, reason: PathClaimReason): void {
    for (const claim of this.list()) {
      if (claim.itemId === undefined && claim.sessionId === sessionId) this.release(claim, reason);
    }
  }

  releaseItem(itemId: string, reason: PathClaimReason): void {
    for (const claim of this.list()) if (claim.itemId === itemId) this.release(claim, reason);
  }

  releaseProject(projectId: string, reason: PathClaimReason): void {
    for (const claim of this.list(projectId)) this.release(claim, reason);
  }

  /** Rebuild live session-owned claims from current live work after a restart. */
  reconcileSessions(
    sessions: readonly Session[],
    projects?: readonly { id: string; archivedAt: string | null }[],
  ): void {
    const archived = new Set(
      (projects ?? []).filter((project) => project.archivedAt).map((project) => project.id),
    );
    for (const session of sessions) {
      if (session.projectId && archived.has(session.projectId)) continue;
      this.syncSession(session, {
        claimReason: "restart_reconciled",
        releaseReason: "restart_reconciled",
      });
    }
  }

  private issueTextFor(
    projectId: string,
    issue: { number: number; title?: string } | null | undefined,
  ): string {
    if (!issue) return "";
    return [issue.title ?? "", this.issueText?.(projectId, issue.number) ?? ""].join("\n");
  }

  private releaseClaims(claims: readonly PathClaim[], reason: PathClaimReason): void {
    for (const claim of claims) this.release(claim, reason);
  }

  private claim(claim: PathClaim, reason: PathClaimReason): void {
    const key = claimKey(claim);
    if (this.live.has(key)) return;
    this.live.set(key, claim);
    this.events.append([
      {
        type: "factory.path_claim.updated",
        sessionId: null,
        payload: { action: "claimed", claim, reason },
      },
    ]);
  }

  private release(claim: PathClaim, reason: PathClaimReason): void {
    const key = claimKey(claim);
    if (!this.live.delete(key)) return;
    this.events.append([
      {
        type: "factory.path_claim.updated",
        sessionId: null,
        payload: { action: "released", claim, reason },
      },
    ]);
  }
}

/** Validate, normalize and deduplicate repository-relative claim paths, preserving first-seen order. */
export function normalizeClaimPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of paths) {
    const parsed = FactoryClaimPath.safeParse(candidate);
    if (!parsed.success) {
      throw new ServiceError(
        400,
        "invalid_claim_path",
        parsed.error.issues[0]?.message ?? "Expected a relative repository path",
      );
    }
    const normalized = pathKey(parsed.data, { platform: "linux", foldCase: false });
    const valid = FactoryClaimPath.safeParse(normalized);
    if (!valid.success) {
      throw new ServiceError(
        400,
        "invalid_claim_path",
        valid.error.issues[0]?.message ?? "Expected a relative repository path",
      );
    }
    if (!seen.has(valid.data)) {
      seen.add(valid.data);
      out.push(valid.data);
    }
  }
  return out;
}

/** Explicit paths take precedence when they repeat a path inferred from issue text. */
export function pathsForItem(
  item: FactoryItem,
): Array<{ path: string; source: "inferred" | "explicit" }> {
  return normalizePaths(item.explicitPaths ?? [], itemPaths(item).join("\n"));
}

/** Validate, normalize and deduplicate claim paths; explicit wins over inferred duplicates. */
export function normalizePaths(
  explicit: readonly string[],
  inferredText: string,
): Array<{ path: string; source: "inferred" | "explicit" }> {
  const paths = new Map<string, { path: string; source: "inferred" | "explicit" }>();
  for (const [source, candidates] of [
    ["inferred", namedPaths(inferredText)],
    ["explicit", explicit],
  ] as const) {
    for (const candidate of candidates) {
      const parsed = FactoryClaimPath.safeParse(candidate);
      if (!parsed.success) continue;
      const normalized = pathKey(parsed.data, { platform: "linux", foldCase: false });
      const valid = FactoryClaimPath.safeParse(normalized);
      if (!valid.success) continue;
      const key = claimPathKey(valid.data);
      paths.set(key, { path: valid.data, source });
    }
  }
  return [...paths.values()];
}

/** Whether a session owns live session claims right now (not queued, ended or archived). */
export function sessionClaimLive(
  session: Pick<Session, "role" | "status" | "archivedAt" | "startedBy">,
): boolean {
  if (session.role !== "agent" || isFactorySession(session)) return false;
  if (session.archivedAt) return false;
  return !["created", "queued", "completed", "failed", "stopped"].includes(session.status);
}

function claimPathKey(path: string): string {
  return pathKey(path);
}

function claimKey(claim: PathClaim): string {
  return `${claim.projectId}\0${claim.itemId ?? ""}\0${claim.sessionId}\0${claimPathKey(claim.path)}`;
}
