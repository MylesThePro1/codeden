import { RelayConnection } from "./relay-connection";
import type { RelayHost, RelayOptions, RelaySocket } from "./relay-types";

export type {
  Json,
  RelayHost,
  RelayOptions,
  RelaySocket,
  RelayTarget,
} from "./relay-types";

/**
 * The per-session CDP relay (§17 Phase 2). It looks like a browser endpoint to a CDP client
 * (the runner's playwright-core `connectOverCDP`), but it only knows one session's views:
 *
 * - browser-level `Target.*` / `Browser.*` calls are answered here (auto-attach with flattened
 *   sessions, creating and closing tabs through the app, extra sessions for `newCDPSession`);
 * - everything sent on a page session goes to that view's `webContents.debugger`, and its
 *   events come back on every session attached to it;
 * - when a view goes away, commands still waiting on it fail at once instead of hanging.
 */
export class CdpRelay {
  private readonly connections = new Set<RelayConnection>();
  private readonly stopAdded: () => void;

  constructor(
    private readonly host: RelayHost,
    private readonly opts: RelayOptions,
  ) {
    this.stopAdded = host.onTargetAdded((target) => {
      for (const c of this.connections) c.targetAdded(target);
    });
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /** A client connected: feed its messages to `receive` and call `close` when it goes. */
  connect(socket: RelaySocket): { receive(data: string): void; close(): void } {
    const connection = new RelayConnection(socket, this.host, this.opts);
    this.connections.add(connection);
    this.opts.onConnections?.(this.connections.size);
    return {
      receive: (data) => connection.receive(data),
      close: () => {
        if (!this.connections.delete(connection)) return;
        connection.dispose();
        this.opts.onConnections?.(this.connections.size);
      },
    };
  }

  /** Drop every client (the session's browser is being torn down or handed off). */
  disconnectAll(): void {
    for (const c of this.connections) c.socket.close();
  }

  dispose(): void {
    this.stopAdded();
    this.disconnectAll();
  }
}
