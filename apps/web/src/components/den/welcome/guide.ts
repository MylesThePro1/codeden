import type { DemoEngine } from "../demo/engine";
import type { Addressee, DenEngine, DenMessage, DenNeed } from "../model/engine";

/** A real button beside a line: it does the thing for whoever would rather not. */
export interface GuideOption {
  label: string;
  primary?: boolean;
  press: () => void;
}

/** One line of the introduction, which stays until the person has done what it asks. */
export interface GuideLine {
  say: string;
  /** Said again, shorter, when the conversation went somewhere else in the meantime. */
  again: string;
  options?: GuideOption[];
  /** Typing "yes" or "ok" presses the first option. */
  agree?: boolean;
  /** Calls `done` once it has happened; returns how to stop watching. */
  until: (done: () => void) => () => void;
}

/** How long a person gets to read a line that was just finished, by its length. */
const readingMs = (text: string) => 700 + text.length * 24;
/** Before a line comes back that something else was said over. */
const REMIND_MS = 2_600;
const AGREES = /^(ok|okay|yes|yeah|yep|sure|go|next|please|show me|let's go|start)\b/i;

/**
 * The orchestrator's voice in the introduction, on top of the scripted engine: it says one line at
 * a time, waits until the person has done it, and stays out of the way of everything else they
 * say. `engine` is what the world gets: the scripted one, with the lines' buttons on it.
 */
export class Guide {
  readonly engine: DenEngine;
  private line: (GuideLine & { message: DenMessage }) | null = null;
  private said = 0;

  constructor(
    readonly demo: DemoEngine,
    private readonly signal: AbortSignal,
  ) {
    const { on, subscribe, now, work, loadEarlier, askStop, stop, resume } = demo;
    this.engine = {
      get state() {
        return demo.state;
      },
      ...{ on, subscribe, now, work, loadEarlier, askStop, stop, resume },
      send: (text, to) => this.send(text, to),
      choose: (needId, optionId) => this.choose(needId, optionId),
    };
  }

  private async send(text: string, to: Addressee): Promise<void> {
    const [first] = this.line?.options ?? [];
    const isForLine = to !== "orchestrator" && to.need === this.line?.message.need?.id;
    if (isForLine && this.line?.agree && first && text.length < 24 && AGREES.test(text.trim())) {
      first.press();
      return;
    }
    // They spoke for themselves: the button has nothing left to offer.
    this.retract();
    await this.demo.send(text, isForLine ? "orchestrator" : to);
  }

  private async choose(needId: string, optionId: string): Promise<void> {
    if (this.line?.message.need?.id === needId) this.line.options?.[Number(optionId)]?.press();
    else await this.demo.choose(needId, optionId);
  }

  /** Says a line and waits until the person has done it. */
  async ask(line: GuideLine): Promise<void> {
    await this.read();
    const { demo, signal } = this;
    const stop = new AbortController();
    const offs: (() => void)[] = [];
    let reminder: ReturnType<typeof setTimeout> | undefined;
    const remind = () => {
      clearTimeout(reminder);
      reminder = setTimeout(() => {
        // Someone still talks, or something else waits for an answer: this can wait.
        if (demo.state.speaking || this.otherQuestion()) remind();
        else this.speak(line, line.again);
      }, REMIND_MS);
    };
    try {
      await new Promise<void>((resolve, reject) => {
        const end = () => reject(signal.reason);
        signal.addEventListener("abort", end, { once: true, signal: stop.signal });
        offs.push(line.until(resolve));
        offs.push(
          demo.on("said", ({ message }) => {
            if (message !== this.line?.message) remind();
          }),
        );
        this.speak(line, line.say);
      });
    } finally {
      clearTimeout(reminder);
      stop.abort();
      for (const off of offs) off();
      this.retract();
    }
  }

  private speak(line: GuideLine, text: string): void {
    this.retract();
    const need: DenNeed | undefined = line.options && {
      id: `guide-${++this.said}`,
      kind: "question",
      workId: null,
      question: text,
      detail: null,
      options: line.options.map(({ label, primary }, i) => ({ id: String(i), label, primary })),
      freeText: false,
    };
    this.line = { ...line, message: this.demo.say(text, need) };
  }

  /** The line's buttons go once it is done, or said again. */
  private retract(): void {
    const id = this.line?.message.need?.id;
    this.line = null;
    if (id) this.demo.close(id, "Done");
  }

  private otherQuestion(): boolean {
    return this.demo.state.messages.some(
      (m) => m.need !== null && m.answered === null && m !== this.line?.message,
    );
  }

  /** Waits until nobody talks, and the last words could be read. */
  async read(): Promise<void> {
    const { state } = this.demo;
    for (;;) {
      while (state.speaking) await this.pause(120);
      const last = state.messages.at(-1);
      if (!last) return;
      await this.pause(last.from === "you" ? 300 : readingMs(last.text));
      if (!state.speaking && state.messages.at(-1) === last) return;
    }
  }

  /** Waits; ends at once, by throwing, when the introduction is over. */
  pause(ms: number): Promise<void> {
    const { signal } = this;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const end = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", end);
        resolve();
      }, ms);
      signal.addEventListener("abort", end, { once: true });
    });
  }
}
