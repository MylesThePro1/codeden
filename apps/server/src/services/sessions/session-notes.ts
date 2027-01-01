import { randomUUID } from "node:crypto";
import {
  agentEventToNewEvent,
  type ItemOf,
  type RawEventEnvelope,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import type { SessionRepo } from "./repo";

/** Session statuses a note never wakes: the session is over, or being ended. */
const NO_WAKE = new Set(["completed", "failed", "stopped"]);

export interface SessionNotesDeps {
  store: EventStore;
  repo: SessionRepo;
  /** Send CodeDen's message to the session, starting a turn (queued while one runs). */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  log?: (message: string) => void;
}

interface NotePayload {
  code: string;
  level: "info" | "warning";
  text: string;
}

/**
 * Notes a runner sends about a session (#638), such as a long-running search outside the
 * workspace being stopped. A stored `session.note` becomes a notice in the session's last root
 * turn plus a `codeden` wake message with the same text, queued behind a running turn or
 * starting the next one, so the agent hears about it whichever provider runs it. An archived or
 * finished session gets neither.
 */
export class SessionNotes {
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: SessionNotesDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "session.note" || !e.sessionId) continue;
      void this.onNote(e.sessionId, e.payload as NotePayload);
    }
  }

  private async onNote(sessionId: string, note: NotePayload): Promise<void> {
    if (this.stopped) return;
    const found = this.deps.repo.find(sessionId);
    if (!found) return;
    const session = found.session;
    const turnId = this.deps.repo.rootTurnIds(session).at(-1);
    if (turnId && session.rootThreadId && !session.archivedAt) {
      const item: ItemOf<"notice"> = {
        id: `session-note-${randomUUID()}`,
        kind: "notice",
        status: "completed",
        level: note.level,
        code: note.code,
        message: note.text,
      };
      try {
        this.deps.store.append([
          agentEventToNewEvent(sessionId, {
            type: "item.completed",
            threadId: session.rootThreadId,
            turnId,
            item,
          }),
        ]);
      } catch (error) {
        this.deps.log?.(`note ${note.code} on ${sessionId}: notice: ${errorMessage(error)}`);
      }
    }
    if (session.archivedAt || NO_WAKE.has(session.status)) return;
    try {
      await this.deps.send(sessionId, { text: note.text, attachments: [], from: "codeden" });
    } catch (error) {
      this.deps.log?.(`note ${note.code} on ${sessionId}: wake: ${errorMessage(error)}`);
    }
  }
}
