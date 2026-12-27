import type { DenProject } from "@codeden/contracts";
import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import { createEmitter } from "../model/emitter";
import { emptyState } from "../model/empty-state";
import type {
  ActivityKind,
  Addressee,
  DenEngine,
  DenMessage,
  DenOption,
  DenState,
} from "../model/engine";
import {
  asksForNewProject,
  asksToResume,
  asksToSee,
  asksToStop,
  asksToStopAll,
  sameWords,
  stopChoice,
} from "../model/phrases";
import { ASKED_AGAIN, SETTLED } from "../model/typed";
import { asksOf } from "./asks";
import { Conversation } from "./conversation";
import { drainedOut, type Facts, factsOf, holdPlaces } from "./facts";
import { Switches } from "./kill-switch";
import { type LiveNeed, NEW_PROJECT, type SettlingCall, STOP_LABELS, stopNeed } from "./needs";
import { News } from "./news";
import { Picture } from "./picture";
import type { LiveActions, LiveData } from "./ports";
import { Questions } from "./questions";
import { reasonFor } from "./reach";
import { cutShortLine, drainedLine, type OnlyOne, type Said, STOPPING } from "./sayings";
import { inScope, nothingOf, waitingIn } from "./scope";
import { isSpeaking, spokenIn } from "./transcript";

/** A conversation whose last words are older than this opens with how things stand now. */
const STALE_MS = 60 * 60_000;

/** CodeDen's real data behind the interface the worlds draw from (§13). */
export class LiveEngine implements DenEngine {
  readonly state: DenState = emptyState();
  private readonly emitter = createEmitter();
  private readonly talk = new Conversation(this.state, this.emitter, () => this.now());
  private readonly picture = new Picture(this.state, this.emitter);
  private readonly switches: Switches;
  private readonly questions: Questions;
  private data: LiveData | null = null;
  private orchestratorId: string | null = null;
  private readonly news = new News(
    this.talk,
    this.state,
    () => this.now(),
    () => (this.data ? inScope(this.data.snapshot, this.data.scope).projects : []),
  );
  /** Other factories than the one that is shown that wait for the person, by name. */
  waitingElsewhere: readonly { id: string; name: string }[] = [];
  /** The factories there were when a new project was begun (`LiveData.newSince`). */
  private hadThen: ReadonlySet<string> = new Set();
  /** "Stop everything" was said while one factory is shown: the open question is about all. */
  private stopsAll = false;
  /** The factories as they were last seen finishing their work before they stop. */
  private drain: Facts | null = null;
  private inTurn = false;
  /** Something changed while nobody could see it: shown as it is when they come back. */
  private missed = false;
  /** They are back, and the snapshot that says what happened meanwhile hasn't come (`useDen`). */
  private catchingUp = false;
  /** The server's clock less this browser's. */
  private skew = 0;
  private readonly offHidden: () => void;

  constructor(private readonly actions: LiveActions) {
    this.switches = new Switches(this.news.heeding(actions), (said) => this.tellSwitched(said));
    this.questions = new Questions(this.talk, {
      picture: this.picture,
      actions,
      now: this.now,
      isInTurn: () => this.inTurn,
      settle: () => this.settle(),
      undone: (message, error) => this.undone(message, error),
    });
    this.offHidden = onPageHidden(() => this.lookedAt());
  }

  on: DenEngine["on"] = (name, listen) => this.emitter.on(name, listen);
  subscribe: DenEngine["subscribe"] = (listen) => this.emitter.subscribe(listen);
  now = () => Date.now() + this.skew;
  work = (id: string) => this.picture.work(id);
  loadEarlier = () => this.actions.loadEarlier();

  /** Finds the message of words said to the tutorial's guide (`tutorial/guided-engine.ts`). */
  saidElsewhere: ((itemId: string) => string | null) | null = null;

  /** Adds the ways on that the tutorial's guide has from a question about its work. */
  set waysOn(more: ((need: LiveNeed) => DenOption[]) | null) {
    this.questions.queue.waysOn = more;
  }

  /** Nobody listens any more. */
  destroyed = false;
  destroy(): void {
    this.destroyed = true;
    this.offHidden();
    this.questions.destroy();
    this.emitter.clear();
  }

  // ---- what the server says ------------------------------------------------------------------

  /** Takes in the server's side as it is now, and tells the world what changed. */
  update(data: LiveData): void {
    const first = this.data === null;
    // After being cut off, what is shown may be old until the first snapshot from then on; and the
    // past isn't played with it: the world shows what is true now.
    const cutOff = this.state.offline;
    const back = cutOff && !data.offline && data.snapshot !== this.data?.snapshot;
    const unseen = pageHidden();
    // Another factory is shown from now on: a new picture, and nothing in it has just happened.
    const was = this.data;
    const moved = was !== null && (data.scope !== was.scope || data.newSince !== was.newSince);
    if (moved) this.drain = null;
    const late = this.catchingUp && !unseen && data.snapshot !== this.data?.snapshot;
    if (late) this.catchingUp = false;
    if (data.newSince !== null && data.newSince !== was?.newSince)
      this.hadThen = new Set(data.snapshot.projects.map((p) => p.id));
    // The factory that was set up on that page: its conversation goes right on.
    const isSetUp = was?.newSince != null && data.scope !== null && !this.hadThen.has(data.scope);
    const take = () => {
      const known = this.talk.known;
      if (data.newSince !== (this.data?.newSince ?? null)) this.dismissStop();
      this.talk.turnTo(data.newSince);
      this.followChat(data);
      // While the orchestrator writes, only the conversation changes.
      if (this.talk.known !== known || this.isNews(data)) this.takeFacts(data);
      this.data = data;
      // Whoever starts something new isn't told about the rest until they are back.
      if (data.newSince === null) {
        if (first) this.openWith(data);
        else if (moved && !isSetUp) this.arriveAt(data);
        this.news.tell(data);
      }
      this.questions.askNext();
    };
    this.state.offline = data.offline || (cutOff && !back);
    if (first || cutOff || unseen || late || moved) {
      const changed = this.emitter.silently(take) || moved;
      if (unseen) this.missed ||= changed;
      else if (changed && !first) this.emitter.emit("reset", {});
    } else take();
    this.settle();
  }

  private isNews(data: LiveData): boolean {
    const { data: was } = this;
    return (
      was?.snapshot !== data.snapshot ||
      was.scope !== data.scope ||
      was.newSince !== data.newSince ||
      was.requests !== data.requests ||
      was.specs !== data.specs ||
      was.managers !== data.managers ||
      was.orchestratorId !== data.orchestratorId
    );
  }

  private followChat({ transcript, orchestratorId, newSince }: LiveData): void {
    if (orchestratorId !== this.orchestratorId) {
      const replaced = this.orchestratorId !== null;
      this.orchestratorId = orchestratorId;
      if (replaced) {
        this.talk.clear();
        this.emitter.emit("reset", {});
      }
    }
    if (!transcript) return;
    this.inTurn = isSpeaking(transcript);
    this.talk.follow(spokenIn(transcript));
    this.state.earlier = transcript.earlierTurns > 0 && newSince === null;
  }

  private takeFacts(data: LiveData): void {
    const { snapshot } = data;
    const isNew = data.newSince !== null;
    const shown = isNew ? nothingOf(snapshot) : inScope(snapshot, data.scope);
    const isStoppedHere = this.switches.asked === "stop";
    if (snapshot !== this.data?.snapshot) {
      this.skew = Date.parse(snapshot.now) - Date.now();
      this.switches.seen();
    }
    const asks = asksOf(data);
    const { queue } = this.questions;
    // What waits in another factory is asked as well, without a place in this picture.
    const here = new Set<string | null>(shown.items.map((i) => i.id));
    // Only what belongs to what is shown is asked, and what the orchestrator itself wants to know.
    const isAskedHere = ({ projectId }: LiveNeed) =>
      projectId === null || (!isNew && (data.scope === null || projectId === data.scope));
    const all = [
      ...(isNew && !this.talk.hasBegun ? [NEW_PROJECT] : []),
      ...asks.all.filter(isAskedHere).map((n) => (here.has(n.workId) ? n : { ...n, workId: null })),
    ];
    this.waitingElsewhere = isNew
      ? []
      : waitingIn(
          snapshot.projects.filter((p) => !shown.projects.includes(p)),
          asks.all,
        );
    queue.replace(all, this.now());
    // An answer given here counts at once; the server's snapshot follows.
    const needs = new Map([...asks.ofWork].filter(([, n]) => queue.find(n.id)));
    const was = this.picture.facts;
    const next = holdPlaces(
      was,
      factsOf(shown, {
        needs,
        messageOf: ({ sessionId, itemId }) =>
          sessionId === this.orchestratorId
            ? (this.talk.shownFor(itemId)?.id ?? null)
            : (this.saidElsewhere?.(itemId) ?? null),
      }),
    );
    this.picture.take(next, queue.waiting.length);
    if (next.draining) this.drain = next;
    if (!this.drain || next.draining) return;
    // Told once the last agent has stopped, or not at all when it was called off.
    if (next.stopped) {
      if (drainedOut(this.drain, next)) this.talk.say(drainedLine(this.onlyOne));
      // What stopped it from here says so itself.
      else if (!isStoppedHere) this.talk.say(cutShortLine(this.onlyOne));
    } else if (next.projects.every((p) => p.loopState === "stopped") && !isStoppedHere) return;
    this.drain = null;
  }

  /** A tool call of the agent on a piece of work, as it happens. */
  activity(sessionId: string, act: { kind: ActivityKind; label: string; weight: number }): void {
    if (this.picture.activity(sessionId, act)) this.settle();
  }

  /** The first words, when the last ones are from a while ago: how things stand. */
  private openWith(data: LiveData): void {
    this.state.now = this.now();
    const last = this.talk.messages.at(-1);
    const fresh = last !== undefined && this.now() - last.at < STALE_MS;
    if (fresh || this.inTurn || data.snapshot.projects.length === 0) return;
    this.news.open(data);
  }

  /** Another factory is shown: how it stands there takes the place of what was said before. */
  private arriveAt(data: LiveData): void {
    this.questions.reading.leave(this.talk.messages);
    if (this.inTurn || this.talk.underway || data.snapshot.projects.length === 0) return;
    // Back at a question that is still open: that says it all.
    if (this.questions.queue.find(this.talk.asking("need")?.need?.id)) return;
    this.state.now = this.now();
    const name = data.snapshot.projects.find((p) => p.id === data.scope)?.name;
    this.news.open(data, name ? `This is ${name}` : "These are all your factories");
  }

  // ---- what waits on the person --------------------------------------------------------------

  /**
   * What was said didn't get through: the conversation and the work are as they were before, and
   * the world gives the words back to the person with the reason.
   */
  private undone(message: DenMessage, error: unknown): Error {
    this.emitter.silently(() => {
      this.talk.takeBack(message);
      if (this.data) this.takeFacts(this.data);
    });
    this.emitter.emit("reset", {});
    this.settle();
    return reasonFor(error);
  }

  /** Whether a new project is being set up, on a page of its own. */
  private get isNew(): boolean {
    return this.data?.newSince != null;
  }

  async choose(needId: string, optionId: string): Promise<void> {
    if (needId === NEW_PROJECT.id) return this.actions.leaveNew();
    if (this.talk.asking("stop")?.need?.id !== needId)
      return this.questions.choose(needId, optionId);
    if (optionId === "drain" || optionId === "now") await this.stop(optionId);
  }

  /** Whether a question still waits for an answer, also one that is on its way. */
  isOpen = (needId: string): boolean => this.questions.queue.isOpen(needId);

  /** An answer given in the Den's window. `said`: what the person said by it, for the conversation. */
  async decide(needId: string, call: SettlingCall, said: string): Promise<void> {
    this.dismissStop();
    await this.questions.decide(needId, call, said);
  }

  // ---- stopping and starting -----------------------------------------------------------------

  /** The factory that is shown, when there are others besides it. */
  private get onlyOne(): (OnlyOne & { id: string }) | null {
    const projects = this.data?.snapshot.projects ?? [];
    const one = projects.length > 1 ? projects.find((p) => p.id === this.data?.scope) : undefined;
    if (!one) return null;
    const isRunning = (p: DenProject) => !p.killSwitch && p.loopState !== "stopped";
    return {
      id: one.id,
      name: one.name,
      othersRun: projects.some((p) => p !== one && isRunning(p)),
    };
  }

  /** `all`: every factory, although one is shown. */
  askStop(all = false): void {
    if (this.talk.asking("stop")) return;
    this.stopsAll = all;
    const one = all ? null : this.onlyOne;
    // They aren't in this picture, so how much is in flight in them isn't known here.
    const isElsewhere = this.isNew || (all && this.onlyOne !== null);
    // Only when that is sure: a picture that may be old never keeps anyone from stopping.
    const { stopped, offline } = this.state;
    if (stopped && !offline && this.switches.asked !== "go" && !isElsewhere) {
      this.talk.say("It's already stopped. Say go when you want it to carry on.");
      this.settle();
      return;
    }
    const inFlight = isElsewhere ? 1 : this.state.today.inFlight;
    const need = stopNeed(inFlight, `stop-${this.now()}`, one);
    if (isElsewhere)
      need.question =
        "Shall I let the work in flight in all your factories finish first, or stop right now?";
    this.talk.say(need.question, need);
    this.settle();
  }

  async stop(how: "drain" | "now", said?: string): Promise<void> {
    const label = STOP_LABELS[how];
    const asked = this.talk.asking("stop");
    if (asked) {
      this.talk.hear(said ?? label);
      this.talk.answered(asked, label);
    }
    const { offline, today, projects } = this.state;
    const isWorking = today.working > 0 || projects.some((p) => p.scout !== null);
    // Ending the agents takes some seconds, and nobody should wonder whether they were heard.
    if (how === "now" && isWorking && !offline && this.switches.asked !== "stop")
      this.talk.say(STOPPING);
    this.settle();
    const one = this.stopsAll ? null : this.onlyOne;
    this.stopsAll = false;
    await this.switches.stop(how, one);
  }

  async resume(): Promise<void> {
    this.dismissStop();
    this.settle();
    await this.switches.resume(this.onlyOne?.id ?? null);
  }

  /** What came of the switches. A stop question that is open meanwhile stays the last thing said. */
  private tellSwitched(said: Said): void {
    const open = this.talk.asking("stop");
    this.talk.point(said);
    if (open?.need) {
      this.talk.answered(open, ASKED_AGAIN);
      this.talk.say(open.text, open.need);
    }
    this.settle();
  }

  /** Whether "go" has something to start: a stop that holds, or one that is on its way. */
  private get canResume(): boolean {
    const { stopped, draining, projects } = this.state;
    return (
      stopped || draining || this.switches.asked === "stop" || projects.some((p) => p.stoppedInDen)
    );
  }

  /** Anything but an answer closes the question, so a later "now" can never stop the factory. */
  private dismissStop(): void {
    const asked = this.talk.asking("stop");
    if (asked) this.talk.answered(asked, "Carry on");
  }

  // ---- what the person types -----------------------------------------------------------------

  /** What the words mean, in this order (`docs/DESIGN.md` §13.1). */
  async send(raw: string, to: Addressee): Promise<void> {
    const text = raw.trim();
    if (!text) return;
    const needId = to === "orchestrator" ? null : to.need;
    // "Stop" is always the factory's, whatever is open and whoever it was said to: they are asked
    // how, and an agent's option of that name can still be pressed.
    const stop = this.talk.asking("stop");
    const isForStop = stop?.need?.id === needId;
    const how = stop && (isForStop || asksToStop(text)) ? stopChoice(text, isForStop) : null;
    if (how) {
      this.stopsAll ||= asksToStopAll(text);
      return this.stop(how, text);
    }
    if (asksToStop(text)) {
      this.dismissStop();
      this.talk.hear(text);
      return this.askStop(asksToStopAll(text));
    }
    const need = needId === null || isForStop ? undefined : this.questions.queue.find(needId);
    if (needId !== null && !isForStop && !need) throw new Error(SETTLED);
    const own = need && this.questions.picks(need, text);
    if (own) return this.pick(own);
    const isNewProject = need?.id === NEW_PROJECT.id;
    // Words that a question takes as they are never mean the Den itself.
    if (!need?.freeText || isNewProject) {
      const wanted = asksToSee(text, this.data?.snapshot.projects ?? []);
      if (wanted !== undefined) return this.actions.show(wanted);
      if (asksForNewProject(text)) return this.actions.startNew();
    }
    if (isNewProject)
      return sameWords(text, "not now") ? this.actions.leaveNew() : this.beginWith(text);
    if (this.canResume && asksToResume(text)) {
      this.talk.hear(text);
      return this.resume();
    }
    this.dismissStop();
    if (need && (await this.questions.write(need, text))) return;
    await this.tell(text);
  }

  /** Gives an answer, which also closes an open question about stopping. */
  private pick(give: () => Promise<void>): Promise<void> {
    this.dismissStop();
    return give();
  }

  /** What the new project is, in the person's own words. However they put it, it answers that. */
  private async beginWith(text: string): Promise<void> {
    const { queue } = this.questions;
    const asked = this.talk.asking("need");
    const sending = this.tell(text, () => {
      queue.reopen(NEW_PROJECT.id);
      if (asked) asked.answered = null;
    });
    queue.settle(NEW_PROJECT.id);
    if (asked) this.talk.answered(asked, text);
    this.settle();
    await sending;
  }

  /** `undo`: what else has to be put back when it doesn't get through. */
  private async tell(text: string, undo?: () => void): Promise<void> {
    const message = this.talk.hear(text, { sent: true });
    this.settle();
    try {
      await this.actions.send(text);
    } catch (error) {
      undo?.();
      throw this.undone(message, error);
    }
  }

  /** The Den says something by itself, such as why another world is shown. */
  note(text: string): void {
    this.talk.say(text);
    this.settle();
  }

  // ---- telling whoever renders ---------------------------------------------------------------

  /** The page was hidden or is seen again. */
  private lookedAt(): void {
    if (pageHidden()) return;
    this.catchingUp = true;
    if (!this.missed) return;
    this.missed = false;
    this.emitter.emit("reset", {});
    this.settle();
  }

  private settle(): void {
    const { state } = this;
    state.now = this.now();
    state.speaking = this.talk.underway || this.inTurn;
    this.emitter.changed();
  }
}
