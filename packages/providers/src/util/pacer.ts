export interface PacerTimings {
  /** The shortest and longest wait between two automatic messages. */
  minMs: number;
  maxMs: number;
}

/**
 * Spaces out the messages CodeDen sends in an app made for people: one at a time, a while after
 * the one before it was sent and after any turn ended.
 */
export class Pacer {
  private next = 0;

  constructor(private readonly timings: PacerTimings) {}

  /** Wait for this message's turn; resolves false when `signal` stopped the wait. */
  async take(signal: AbortSignal, onWait?: (ms: number) => void): Promise<boolean> {
    let told = false;
    while (!signal.aborted) {
      const wait = this.next - Date.now();
      if (wait <= 0) {
        this.rest();
        return true;
      }
      if (!told) onWait?.(wait);
      told = true;
      await pause(wait, signal);
    }
    return false;
  }

  /** A turn ended: nothing is sent for a while. */
  rest(): void {
    const { minMs, maxMs } = this.timings;
    this.next = Math.max(this.next, Date.now() + minMs + Math.random() * (maxMs - minMs));
  }
}

/** Owner-agreed pace for apps that allow automatic messages by permission. */
export const AUTOMATIC_SEND_PACE: PacerTimings = { minMs: 60_000, maxMs: 120_000 };

/** Set in a session's environment when the user let CodeDen send in this provider's app. */
export const AUTOMATIC_SEND_ENV = "CODEDEN_AUTOMATIC_SEND";

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
    if (signal.aborted) end();
  });
}
