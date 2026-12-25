import type { DenNeed, DenWork } from "../model/engine";
import { list, words } from "../model/words";
import type { Guide, GuideLine } from "./guide";

/** What the introduction needs of the page around the world. */
export interface LessonPage {
  /** A finger rather than a pointer: there are no edges to reach for. */
  readonly touch: boolean;
  /** The person's own factories, by name, once that is known. */
  factories(): string[] | undefined;
  /** Whether this browser can show another world than the one on screen. */
  readonly canChangeWorld: boolean;
  readonly awake: boolean;
  onAwake(listen: () => void): () => void;
  /** Keeps the controls showing, for as long as the lesson is about them. */
  keepControls(on: boolean): void;
  settings(open: boolean): void;
  onWorld(listen: () => void): () => void;
}

/** What comes after the introduction: the Den itself, or the tutorial for a first factory. */
export type LessonEnd = "den" | "tutorial";

const EXAMPLE = "Add a wish list";
const QUESTION = "Should everyone get it right away, or only you at first?";

/**
 * The introduction to the Den, in the order it is lived: ask, answer, reach, stop, go, and see the
 * same factory another way. Every line waits for the person; what they already did is not asked.
 */
export async function teach(guide: Guide, page: LessonPage): Promise<LessonEnd> {
  const { demo } = guide;
  let stopped = false;
  let changedWorld = false;
  const offs = [
    demo.on("stopped", () => {
      stopped = true;
    }),
    demo.on("draining", () => {
      stopped = true;
    }),
    page.onWorld(() => {
      changedWorld = true;
    }),
  ];
  const held = () => demo.state.stopped || demo.state.draining;

  try {
    const work = await ask(guide);
    if (held()) await guide.ask(go(guide));
    await decide(guide, work);

    await guide.ask({
      say: `The controls stay out of sight until you reach for them. ${reachFor(page)}`,
      again: reachFor(page),
      options: [{ label: "Show me", press: () => page.keepControls(true) }],
      until: (done) => {
        const look = () => {
          if (page.awake) done();
        };
        look();
        return page.onAwake(look);
      },
    });
    page.keepControls(true);

    if (!stopped)
      await guide.ask({
        say: "One switch stops everything, and the cog holds the rest. Press the switch, or type stop.",
        again: "Press the switch, or type stop.",
        until: (done) => both(demo.on("stopped", done), demo.on("draining", done)),
      });
    if (held()) await guide.ask(go(guide));

    if (!changedWorld && page.canChangeWorld)
      await guide.ask({
        say: "The same factory can look quite different. Open the cog and pick another world.",
        again: "Open the cog and pick another world.",
        options: [{ label: "Open it for me", press: () => page.settings(true) }],
        until: page.onWorld,
      });
    // The new world comes in first; then the panel makes room for it.
    await guide.pause(1_100);
    page.settings(false);
    page.keepControls(false);
    await guide.pause(500);
    return await finish(guide, page);
  } finally {
    for (const off of offs) off();
  }
}

/** Their own sentence becomes a piece of work. */
async function ask(guide: Guide): Promise<DenWork> {
  let theirs: DenWork | undefined;
  await guide.ask({
    say: "Welcome to the Den. This is an example factory, so nothing here is real. Ask it for something small, like a wish list.",
    again: "Ask for something small, like a wish list.",
    options: [{ label: EXAMPLE, press: () => void guide.engine.send(EXAMPLE, "orchestrator") }],
    until: (done) =>
      guide.demo.on("filed", ({ work }) => {
        if (work.source !== "you") return;
        theirs = work;
        done();
      }),
  });
  // The sentence is still on its way into the factory: that is the thing to look at.
  await guide.pause(3_800);
  return theirs as DenWork;
}

/** It needs a decision, which comes to them and is answered right there. */
async function decide(guide: Guide, work: DenWork): Promise<void> {
  await guide.read();
  if (work.state === "done") return;
  const need: Pick<DenNeed, "kind" | "question" | "detail" | "options"> = {
    kind: "answer",
    question: QUESTION,
    detail: null,
    options: [
      { id: "everyone", label: "Everyone", primary: true },
      { id: "me", label: "Only me at first" },
    ],
  };
  guide.demo.raise(
    work.id,
    need,
    `Agents plan, build and check it from here. When they need you, I ask. ${QUESTION}`,
  );
  while (work.need) await guide.pause(150);
}

function go(guide: Guide): GuideLine {
  const { demo } = guide;
  return {
    say: demo.state.stopped
      ? "Nothing moves until you say so. Type go."
      : "Type go, and it carries on.",
    again: "Type go, and it carries on.",
    options: [{ label: "Go", press: () => void demo.send("Go", "orchestrator") }],
    until: (done) => demo.on("resumed", done),
  };
}

/** One clear sentence, and then it is real. */
async function finish(guide: Guide, page: LessonPage): Promise<LessonEnd> {
  let end: LessonEnd = "den";
  let decided = () => {};
  const choose = (what: LessonEnd) => () => {
    end = what;
    decided();
  };
  const until = (done: () => void) => {
    decided = done;
    return () => {};
  };
  const names = page.factories();
  if (names?.length === 0)
    await guide.ask({
      say: "That's all there is to it. Next we can build a small factory together, a real one.",
      again: "Next we can build a small factory together, a real one.",
      options: [
        { label: "Show me how", primary: true, press: choose("tutorial") },
        { label: "Not now", press: choose("den") },
      ],
      agree: true,
      until,
    });
  else
    await guide.ask({
      say: `That's all there is to it. ${nextIs(names ?? [])}`,
      again: nextIs(names ?? []),
      options: [{ label: "Take me there", primary: true, press: choose("den") }],
      agree: true,
      until,
    });
  return end;
}

function nextIs(names: string[]): string {
  if (names.length === 2) return `Next are your own factories, ${list(names)}.`;
  if (names.length > 2) return `Next are your own ${words(names.length)} factories.`;
  return `Next is your own factory${names[0] ? `, ${names[0]}` : ""}.`;
}

const reachFor = (page: LessonPage) =>
  page.touch ? "Tap an empty part of the screen." : "Move the pointer to an edge, or press Tab.";

const both = (a: () => void, b: () => void) => () => {
  a();
  b();
};
