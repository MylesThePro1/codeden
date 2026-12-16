import { type UiClientMessage, UiServerMessage } from "@codeden/contracts";
import type { TranscriptWatchMessage } from "./client";

export type ConnectionState = "connecting" | "open" | "closed";

/**
 * How long a socket may sit open without the server's `hello` before it is closed and retried.
 * The server greets on open, so anything longer means the greeting was lost or the peer is not
 * this server; without the timeout the UI waits in "connecting" for ever.
 */
export const REALTIME_HELLO_TIMEOUT_MS = 10_000;

/**
 * Post-`hello` heartbeat (#65): while subscribed or watching, ping this often (the server
 * answers `pong`); a ping with no `pong` within the pong timeout means a half-open
 * connection the peer never closes, so the socket is closed and the existing backoff
 * reconnect + resubscribe runs.
 */
export const REALTIME_PING_INTERVAL_MS = 25_000;
export const REALTIME_PONG_TIMEOUT_MS = 10_000;

interface Subscription {
  seq: number;
  listener: (msg: UiServerMessage) => void;
}

interface Watch {
  seq: number;
  listeners: Set<(msg: TranscriptWatchMessage) => void>;
}

/**
 * The UI WebSocket (`/ws`, §6). One socket carries the global domain stream (`subscribe`,
 * agent events off) and per-session transcript watches (`watch_session`). It reconnects with
 * backoff and resumes from the highest seq seen on every stream.
 */
export class RealtimeSocket {
  private ws: WebSocket | undefined;
  private subscription: Subscription | undefined;
  private readonly watches = new Map<string, Watch>();
  private readonly stateListeners = new Set<(s: ConnectionState) => void>();
  private state: ConnectionState = "closed";
  private delay = 500;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private helloTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private pingSeq = 0;
  private awaitingPong: string | undefined;

  constructor(private readonly url: string) {}

  subscribe(fromSeq: number, listener: (msg: UiServerMessage) => void): () => void {
    const sub: Subscription = { seq: fromSeq, listener };
    this.subscription = sub;
    this.ensureOpen();
    this.sendSubscribe();
    return () => {
      if (this.subscription !== sub) return;
      this.subscription = undefined;
      this.send({ type: "unsubscribe" });
      this.closeIfIdle();
    };
  }

  watch(
    sessionId: string,
    fromSeq: number,
    listener: (msg: TranscriptWatchMessage) => void,
  ): () => void {
    let watch = this.watches.get(sessionId);
    if (!watch) {
      watch = { seq: fromSeq, listeners: new Set() };
      this.watches.set(sessionId, watch);
      this.ensureOpen();
      this.send({ type: "watch_session", sessionId, fromSeq });
    } else if (fromSeq < watch.seq) {
      // A fresh snapshot older than the live watch: replay from there for this listener too.
      watch.seq = fromSeq;
      this.send({ type: "watch_session", sessionId, fromSeq });
    }
    watch.listeners.add(listener);
    const current = watch;
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size > 0 || this.watches.get(sessionId) !== current) return;
      this.watches.delete(sessionId);
      this.send({ type: "unwatch_session", sessionId });
      this.closeIfIdle();
    };
  }

  onState(listener: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    for (const l of this.stateListeners) l(state);
  }

  private ensureOpen(): void {
    if (this.ws || this.timer) return;
    this.connect();
  }

  private connect(): void {
    this.timer = undefined;
    this.setState("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.delay = 500;
      this.sendSubscribe();
      for (const [sessionId, w] of this.watches) {
        this.send({ type: "watch_session", sessionId, fromSeq: w.seq });
      }
      clearTimeout(this.helloTimer);
      this.helloTimer = setTimeout(() => {
        // Never greeted: close so `onclose` reconnects with backoff instead of waiting for ever.
        if (this.ws === ws) ws.close();
      }, REALTIME_HELLO_TIMEOUT_MS);
    };
    ws.onmessage = (event) => this.onMessage(event.data);
    ws.onclose = () => {
      // Only the current socket's close clears its greeting timer (a replaced socket's
      // close must not cancel its successor's).
      if (this.ws !== ws) return;
      clearTimeout(this.helloTimer);
      this.stopHeartbeat();
      this.ws = undefined;
      this.setState("closed");
      if (!this.subscription && this.watches.size === 0) return;
      this.timer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, 10_000);
    };
  }

  private onMessage(data: unknown): void {
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      return;
    }
    const parsed = UiServerMessage.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    switch (msg.type) {
      case "hello":
        clearTimeout(this.helloTimer);
        this.setState("open");
        this.startHeartbeat();
        break;
      case "pong":
        if (msg.id === this.awaitingPong) {
          this.awaitingPong = undefined;
          clearTimeout(this.pongTimer);
          this.pongTimer = undefined;
        }
        break;
      case "events": {
        const sub = this.subscription;
        if (sub) for (const e of msg.events) sub.seq = Math.max(sub.seq, e.seq);
        break;
      }
      case "resync":
        if (this.subscription) this.subscription.seq = msg.seq;
        break;
      case "transcript":
      case "transcript_resync": {
        const watch = this.watches.get(msg.sessionId);
        if (!watch) return;
        watch.seq = Math.max(watch.seq, msg.seq);
        for (const l of watch.listeners) l(msg);
        return;
      }
      default:
        break;
    }
    this.subscription?.listener(msg);
  }

  private sendSubscribe(): void {
    if (this.subscription) {
      this.send({ type: "subscribe", fromSeq: this.subscription.seq, agentEvents: false });
    }
  }

  private send(msg: UiClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /**
   * Ping every `REALTIME_PING_INTERVAL_MS` while subscribed or watching, expecting `pong`
   * within `REALTIME_PONG_TIMEOUT_MS`; on timeout close the socket so `onclose` reconnects
   * with backoff and resubscribes (#65). Started on `hello` (the pre-hello case has its own
   * timer) and stopped when the socket closes or goes idle.
   */
  private startHeartbeat(): void {
    if (this.pingTimer || (!this.subscription && this.watches.size === 0)) return;
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws) return this.stopHeartbeat();
      const id = String(++this.pingSeq);
      this.awaitingPong = id;
      this.send({ type: "ping", id });
      clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        this.pongTimer = undefined;
        this.awaitingPong = undefined;
        // No pong: half-open. Close so `onclose` reconnects; only the current socket's
        // timeout may close it, a replaced socket's must not touch its successor.
        if (this.ws === ws) ws.close();
      }, REALTIME_PONG_TIMEOUT_MS);
    }, REALTIME_PING_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
    this.awaitingPong = undefined;
  }

  private closeIfIdle(): void {
    if (this.subscription || this.watches.size > 0) return;
    const ws = this.ws;
    this.ws = undefined;
    clearTimeout(this.helloTimer);
    this.stopHeartbeat();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    ws?.close();
    this.setState("closed");
  }
}
