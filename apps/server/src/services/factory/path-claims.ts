import {
  FactoryClaimPath,
  type FactoryItem,
  type PathClaim,
  type PathClaimReason,
  pathKey,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { ServiceError } from "../errors";
import { itemPaths } from "./item-paths";

export interface PathClaimSyncOptions {
  claimReason?: PathClaimReason;
  releaseReason?: PathClaimReason;
}

export interface SessionPathClaimUpdate {
  paths: string[];
  claims: PathClaim[];
}

/** Live path ownership. Events are audit history; only current items/sessions rebuild this set. */
export class PathClaims {
  private readonly live = new Map<string, PathClaim>();

  constructor(private readonly events: EventStore) {}

  list(projectId?: string): PathClaim[] {
    return [...this.live.values()]
      .filter((claim) => projectId === undefined || claim.projectId === projectId)
      .sort(
        (a, b) =>
          a.projectId.localeCompare(b.projectId) ||
          a.path.localeCompare(b.path) ||
          (a.itemId ?? "").localeCompare(b.itemId ?? "") ||
          a.sessionId.localeCompare(b.sessionId) ||
          a.source.localeCompare(b.source),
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
    const wantedByKey = new Map(desired.map((path) => [claimPathKey(path.path), path]));
    const existing = this.list().filter((claim) => claim.itemId === item.id);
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
          projectId: item.projectId,
          itemId: item.id,
          sessionId,
          path: wanted.path,
          source: wanted.source,
          claimedAt: new Date().toISOString(),
        },
        options.claimReason ?? "work_started",
      );
    }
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
          itemId: null,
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

  releaseSession(sessionId: string, reason: PathClaimReason): void {
    for (const claim of this.list()) if (claim.sessionId === sessionId) this.release(claim, reason);
  }

  releaseItem(itemId: string, reason: PathClaimReason): void {
    for (const claim of this.list())
      if (claim.itemId === itemId && claim.source !== "agent") this.release(claim, reason);
  }

  releaseProject(projectId: string, reason: PathClaimReason): void {
    for (const claim of this.list(projectId)) this.release(claim, reason);
  }

  private agentClaims(projectId: string, sessionId: string): PathClaim[] {
    return this.list(projectId).filter(
      (claim) => claim.sessionId === sessionId && claim.source === "agent",
    );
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

/** Validate, normalize and deduplicate repository-relative claim paths, preserving order. */
export function normalizeClaimPaths(paths: readonly string[]): string[] {
  const normalized = new Map<string, string>();
  for (const candidate of paths) {
    const parsed = FactoryClaimPath.safeParse(candidate);
    if (!parsed.success) {
      throw new ServiceError(
        400,
        "invalid_claim_path",
        parsed.error.issues[0]?.message ?? "Expected a relative repository path",
      );
    }
    const path = FactoryClaimPath.parse(
      pathKey(parsed.data, { platform: "linux", foldCase: false }),
    );
    normalized.set(claimPathKey(path), path);
  }
  return [...normalized.values()];
}

/** Explicit paths take precedence when they repeat a path inferred from issue text. */
export function pathsForItem(
  item: FactoryItem,
): Array<{ path: string; source: "inferred" | "explicit" }> {
  const paths = new Map<string, { path: string; source: "inferred" | "explicit" }>();
  for (const [source, candidates] of [
    ["inferred", itemPaths(item)],
    ["explicit", item.explicitPaths ?? []],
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

function claimPathKey(path: string): string {
  return pathKey(path);
}

function claimKey(claim: PathClaim): string {
  return `${claim.projectId}\0${claim.itemId ?? ""}\0${claim.sessionId}\0${claimPathKey(claim.path)}`;
}
