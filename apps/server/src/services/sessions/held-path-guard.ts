import {
  type AgentEventOf,
  agentEventToNewEvent,
  HELD_PATH_NOTICE,
  type Item,
  type ItemOf,
  type RawEventEnvelope,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import type { PathClaims } from "../path-claims";
import { normalizeEditedPath } from "./circles";
import type { SessionRepo } from "./repo";

export interface HeldPathGuardDeps {
  store: EventStore;
  repo: SessionRepo;
  pathClaims: PathClaims;
  log?: (message: string) => void;
}

export function heldPathNoticeId(turnId: string, path: string): string {
  const slug = path.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  return `held-path-${turnId}-${slug}`.slice(0, 200);
}

export function heldPathMessage(path: string, holder: Session): string {
  const name = holder.title ?? holder.purpose;
  return `\`${path}\` is held by another live session: "${name}" (session ${holder.id}). Your edit may collide with its work.`;
}

/** Terminal statuses: a holder there has finished and no longer holds its paths. */
const FINISHED: ReadonlySet<string> = new Set(["completed", "failed", "stopped"]);

function liveHolder(session: Session | undefined): session is Session {
  return !!session && !session.archivedAt && !FINISHED.has(session.status);
}

/**
 * The held-path guard (#586): while an agent session edits paths, a path another live session
 * holds (from the in-memory path claims, published per project and cleared when the holder
 * stops) gets one advisory notice card in the turn, naming the other session. Nothing blocks.
 * Seen notices are remembered per session and path; a restart clears that like the claims.
 */
export class HeldPathGuard {
  private readonly notified = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: HeldPathGuardDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.notified.clear();
  }

  private onEvents(events: RawEventEnvelope[]): void {
    if (this.stopped) return;
    for (const e of events) {
      if (!e.sessionId || e.type !== "agent.item.completed") continue;
      const event = e.payload as AgentEventOf<"item.completed">;
      if (event.item.kind !== "tool_call") continue;
      const item = event.item as ItemOf<"tool_call">;
      if (item.toolKind !== "file_edit") continue;
      this.onEdit(e.sessionId, event, item);
    }
  }

  private onEdit(
    sessionId: string,
    event: AgentEventOf<"item.completed">,
    item: ItemOf<"tool_call">,
  ): void {
    if (item.toolKind !== "file_edit") return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (session?.role !== "agent" || session.archivedAt || !session.projectId) return;
    const roots = [session.worktreePath, session.cwd];
    for (const change of item.changes) {
      const path = normalizeEditedPath(change.path, roots);
      if (!path) continue;
      const key = `${sessionId}\0${path}`;
      if (this.notified.has(key)) continue;
      const [overlap] = this.deps.pathClaims.overlaps(
        session.projectId,
        [path],
        new Set([sessionId]),
      );
      if (!overlap) continue;
      const holder = this.deps.repo.find(overlap.sessionId)?.session;
      if (!liveHolder(holder)) continue;
      this.notified.add(key);
      this.card(sessionId, event, path, holder);
    }
  }

  private card(
    sessionId: string,
    event: AgentEventOf<"item.completed">,
    path: string,
    holder: Session,
  ): void {
    if (this.stopped) return;
    const item: Item = {
      id: heldPathNoticeId(event.turnId, path),
      kind: "notice",
      status: "completed",
      level: "warning",
      code: HELD_PATH_NOTICE,
      message: heldPathMessage(path, holder),
      data: { path, holderSessionId: holder.id } as any,
    };
    try {
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type: "item.completed",
          threadId: event.threadId,
          turnId: event.turnId,
          item,
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`held paths for ${sessionId}: card: ${errorMessage(error)}`);
    }
  }
}
