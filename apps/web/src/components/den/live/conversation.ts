import { withoutBidi } from "@codeden/contracts";
import { sameDocuments } from "../model/documents";
import type { DenEmitter } from "../model/emitter";
import type { DenEvents, DenLink, DenMessage, DenNeed, DenState } from "../model/engine";
import type { Spoken } from "./transcript";

/**
 * The conversation on screen: the orchestrator's chat, and between it what the Den itself asks and
 * is told (what waits on the person, stopping, starting again), which no model ever sees. Messages
 * keep their object and their id for as long as they are shown.
 */
export class Conversation {
  /** The shown message of each transcript item. */
  private byItem = new Map<string, DenMessage>();
  /** Sent, and not yet back from the server as an item of the transcript. */
  private sent: DenMessage[] = [];
  /** What is on screen begins here; null: with the first message there is. */
  private since: number | null = null;
  /** What was said before that, kept up to date out of sight. */
  private before: DenMessage[] = [];
  private ids = 0;

  constructor(
    /** Where the messages are kept, so the state always has a message before its event is told. */
    private readonly state: Pick<DenState, "messages">,
    private readonly emitter: DenEmitter,
    private readonly now: () => number,
  ) {}

  get messages(): DenMessage[] {
    return this.state.messages;
  }

  private set messages(messages: DenMessage[]) {
    this.state.messages = messages;
  }

  /** How many items of the transcript are shown. */
  get known(): number {
    return this.byItem.size;
  }

  /** Starts over with another chat. What was sent before its first turn belongs to the new one. */
  clear(): void {
    this.messages = [...this.sent];
    this.before = [];
    this.byItem.clear();
  }

  /**
   * Turns to a fresh page, on which only what is said from `since` on is shown; null brings back
   * everything, with that page at its end if anybody wrote on it. Nothing is told of it: the state
   * is another one, so whoever calls says that it was replaced.
   */
  turnTo(since: number | null): void {
    if (since === this.since) return;
    const all = [...this.before, ...(this.hasBegun ? this.messages : [])];
    this.since = since;
    this.before = since === null ? [] : all.filter((m) => m.at < since);
    this.messages = since === null ? all : all.filter((m) => m.at >= since);
  }

  /** Whether the person has said anything on the page that is shown. */
  get hasBegun(): boolean {
    return this.since === null || this.messages.some((m) => m.from === "you");
  }

  /** Whether something the person sent hasn't shown up in the orchestrator's chat yet. */
  get underway(): boolean {
    return this.sent.length > 0;
  }

  /** The message a transcript item is shown as. */
  shownFor(itemId: string): DenMessage | undefined {
    return this.byItem.get(itemId);
  }

  /** Takes in the chat as it is now: new messages, more words, earlier turns. */
  follow(spoken: Spoken[]): void {
    const firstKnown = spoken.findIndex((s) => this.byItem.has(s.id));
    const earlier: DenMessage[] = [];
    const { since } = this;
    // The page goes on from the first thing on it: an answer to what was said before stays there,
    // however late it comes, and one to what was said here comes here.
    let isHere = since === null;
    spoken.forEach((s, i) => {
      const known = this.byItem.get(s.id) ?? this.claimSent(s);
      isHere ||= known ? this.messages.includes(known) : s.begunAt >= (since ?? 0);
      if (known) this.grow(known, s);
      else if (i < firstKnown) earlier.push(this.make(s));
      else if (isHere) this.arrive(s);
      else this.before = [...this.before, this.make(s)];
    });
    if (earlier.length === 0) return;
    if (since !== null) {
      this.before = [...earlier, ...this.before];
      return;
    }
    this.messages = [...earlier, ...this.messages];
    this.emitter.emit("earlier", { messages: earlier });
  }

  private make({ begunAt: _, ...s }: Spoken): DenMessage {
    const message: DenMessage = { ...s, need: null, answered: null };
    this.byItem.set(s.id, message);
    return message;
  }

  private arrive(s: Spoken): void {
    // Told as it came: first empty, then its words, so every world shows them the same way.
    const { id, from, at, begunAt } = s;
    const message = this.make(
      from === "you" ? s : { id, from, at, begunAt, text: "", streaming: true },
    );
    this.messages = [...this.messages, message];
    this.emitter.emit("message", { message });
    this.grow(message, s);
  }

  private grow(message: DenMessage, spoken: Spoken): void {
    const { text, streaming, links, markdown, documents } = spoken;
    if (message.from === "you") return;
    if (markdown !== undefined) message.markdown = markdown;
    if (links) message.links = links;
    const isMore = !sameDocuments(message.documents, documents);
    if (documents) message.documents = documents;
    if (text !== message.text) {
      const grew = text.startsWith(message.text);
      const delta = grew ? text.slice(message.text.length) : "";
      message.text = text;
      if (grew) this.tell("delta", { message, delta });
      // Words that were already shown changed: show the message as it is now.
      else if (this.messages.includes(message)) this.emitter.emit("reset", {});
    } else if (isMore) this.tell("delta", { message, delta: "" });
    if (!message.streaming || streaming) return;
    message.streaming = false;
    this.tell("said", { message });
  }

  /** Tells of a message, unless it isn't on the page that is shown. */
  private tell<K extends "delta" | "said">(name: K, event: DenEvents[K]): void {
    if (this.since === null || this.messages.includes(event.message))
      this.emitter.emit(name, event);
  }

  /** The message this one was shown as when it was sent, before the server had it. */
  private claimSent(s: Spoken): DenMessage | undefined {
    if (s.from !== "you") return undefined;
    const at = this.sent.findIndex((m) => m.text.trim() === s.text.trim());
    const message = this.sent[at];
    if (!message) return undefined;
    this.sent.splice(at, 1);
    this.byItem.set(s.id, message);
    return message;
  }

  private add(
    from: DenMessage["from"],
    { text, links }: { text: string; links?: readonly DenLink[] },
    need: DenNeed | null = null,
  ): DenMessage {
    const message: DenMessage = {
      id: `here-${++this.ids}`,
      from,
      text,
      ...(links?.length ? { links } : {}),
      streaming: false,
      at: this.now(),
      need,
      answered: null,
    };
    this.messages = [...this.messages, message];
    this.emitter.emit("message", { message });
    return message;
  }

  /** The Den itself says or asks something. */
  say(text: string, need: DenNeed | null = null): DenMessage {
    return this.add("den", { text: withoutBidi(text) }, need);
  }

  /** The same, with a way on in its words. */
  point(said: { text: string; links: readonly DenLink[] }): DenMessage {
    return this.add("den", said);
  }

  /** The person says something. `sent`: to the orchestrator, so the transcript will have it too. */
  hear(text: string, { sent = false } = {}): DenMessage {
    const message = this.add("you", { text });
    if (sent) this.sent.push(message);
    return message;
  }

  /** What was said didn't get through: it was never said. */
  takeBack(message: DenMessage): void {
    this.sent = this.sent.filter((m) => m !== message);
    this.messages = this.messages.filter((m) => m !== message);
    this.before = this.before.filter((m) => m !== message);
  }

  /** The open question about stopping, or about something that waits on the person. */
  asking(about: "stop" | "need"): DenMessage | undefined {
    return this.messages.findLast(
      (m) => m.need && m.answered === null && (m.need.kind === "stop") === (about === "stop"),
    );
  }

  answered(message: DenMessage, label: string): void {
    message.answered = label;
    this.emitter.emit("answered", { message });
  }
}
