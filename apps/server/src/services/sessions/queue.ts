import type {
  ProviderInfo,
  QueuedMessage,
  QueuedMessageList,
  SendQueuedNowResponse,
} from "@codeden/contracts";
import { badRequest, conflict, errorMessage, notFound } from "../errors";
import { type ArtifactLookup, clientInput } from "./client-items";
import type { Outbox } from "./outbox";
import { isNoTurnError } from "./outbox-holds";
import type { SessionRepo } from "./repo";
import type { SessionService } from "./session-service";

export interface QueueServiceDeps {
  outbox: Outbox;
  repo: SessionRepo;
  sessions: SessionService;
  artifacts: ArtifactLookup;
  /** The providers loaded by the runner that hosts this session. */
  providers: (sessionId: string) => ProviderInfo[];
}

const BUSY = new Set(["running", "waiting"]);

/**
 * The queued-message tray (`/api/sessions/:id/queue`): list, edit, delete and send-now.
 * Messages are taken from the `Outbox` synchronously, so a request racing delivery either
 * wins or answers 409 `already_sent`; it never acts on a message that is being delivered.
 */
export class QueueService {
  constructor(private readonly deps: QueueServiceDeps) {}

  /**
   * A session's queued messages as the browser sees them, next first, with the hold on their
   * delivery when there is one. The count, the next message's wait and the reason all come
   * from this one answer.
   */
  list(sessionId: string): QueuedMessageList {
    this.deps.repo.get(sessionId);
    const hold = this.deps.sessions.holdInfo(sessionId);
    return {
      messages: this.deps.outbox.list(sessionId).map((m) => this.present(m)),
      ...(hold ? { hold } : {}),
    };
  }

  edit(sessionId: string, messageId: string, text: string): QueuedMessage {
    const message = this.require(sessionId, messageId);
    if (!text.trim() && message.input.attachments.length === 0) {
      throw badRequest("A queued message needs text or an attachment", "empty_message");
    }
    return this.present(this.deps.outbox.edit(message, text));
  }

  delete(sessionId: string, messageId: string): void {
    this.deps.outbox.remove(this.require(sessionId, messageId), "deleted");
    this.deps.sessions.forgetTurnWait(sessionId);
    // The last message is gone: a hold on its delivery has nothing left to wait for.
    if (this.deps.outbox.count(sessionId) === 0) this.deps.sessions.releaseQueueHold(sessionId);
  }

  /**
   * Get a queued message moving now:
   * - no turn running: deliver the queue now, in order;
   * - a steerable turn running: fold it into that turn (steer);
   * - a turn running that cannot steer: end it, keeping the queue, so the queue goes next.
   * A message taken for a steer is out of the queue before anything is awaited, and put back
   * exactly once if the steer fails: it can never be delivered twice.
   */
  async sendNow(sessionId: string, messageId: string): Promise<SendQueuedNowResponse> {
    const message = this.require(sessionId, messageId);
    const session = this.deps.repo.get(sessionId);
    if (!BUSY.has(session.status)) {
      // An idle session drains at once: the head of the queue goes, in order. The user asked, so
      // it ends the limited state (#89) just like a message of theirs would.
      this.deps.sessions.endLimited(sessionId);
      return this.drain(sessionId, messageId);
    }
    // A busy status with no turn behind it (a lost turn end): settle it and drain, instead of
    // steering or interrupting a turn that does not exist.
    if (this.deps.sessions.settleStaleTurn(sessionId)) return this.drain(sessionId, messageId);
    const canSteer = this.deps.providers(sessionId).find((p) => p.id === session.provider)
      ?.capabilities.steer;
    if (canSteer) {
      // Taken out before anything is awaited: delivery can no longer pick it up.
      this.deps.outbox.remove(message, "sent");
      try {
        await this.deps.sessions.steer(sessionId, message.input);
        return { status: "steered" };
      } catch (error) {
        this.deps.outbox.restore(message);
        // The turn was over after all: settle the status and let the queue go.
        if (isNoTurnError(error)) {
          this.deps.sessions.settleStaleTurn(sessionId, true);
          return this.drain(sessionId, messageId);
        }
        void this.deps.sessions.flushOutbox(sessionId).catch(() => undefined);
        throw error;
      }
    }
    // It stays queued (in order) and the turn's end delivers it: interrupt, never clear.
    try {
      await this.deps.sessions.interruptKeepingQueue(sessionId);
    } catch (error) {
      if (!isNoTurnError(error)) throw error;
    }
    void this.deps.sessions.flushOutbox(sessionId).catch(() => undefined);
    return { status: "interrupted" };
  }

  /** Try delivery now, and say why when the message is still waiting afterwards. */
  private async drain(sessionId: string, messageId: string): Promise<SendQueuedNowResponse> {
    const head = this.deps.outbox.peek(sessionId)?.id;
    this.deps.sessions.releaseQueueHold(sessionId);
    let failure: string | undefined;
    await this.deps.sessions.flushOutbox(sessionId).catch((error) => {
      failure = errorMessage(error);
    });
    if (!this.deps.outbox.get(sessionId, messageId)) return { status: "sent" };
    if (head !== messageId && !this.deps.outbox.get(sessionId, head ?? ""))
      return { status: "queued" };
    const reason =
      this.deps.sessions.holdInfo(sessionId)?.reason ??
      this.deps.repo.get(sessionId).workspace?.waiting?.reason ??
      failure;
    return { status: "queued", ...(reason ? { reason } : {}) };
  }

  /** The queued message, or 409 `already_sent` / 404 when it is no longer queued. */
  private require(sessionId: string, messageId: string): QueuedMessage {
    this.deps.repo.get(sessionId);
    const message = this.deps.outbox.get(sessionId, messageId);
    if (message) return message;
    const reason = this.deps.outbox.dequeuedReason(sessionId, messageId);
    if (reason === "sent") throw conflict("This message was already sent", "already_sent");
    if (reason) throw conflict("This message is no longer queued", "no_longer_queued");
    throw notFound("No such queued message", "queued_message_not_found");
  }

  private present(message: QueuedMessage): QueuedMessage {
    return { ...message, input: clientInput(message.input, this.deps.artifacts) };
  }
}
