import {
  type Tutorial,
  type TutorialMoment,
  tutorialMomentId,
  withoutBidi,
} from "@codeden/contracts";
import { LABELS } from "./labels";
import {
  askQuestion,
  budgetOf,
  connectedQuestion,
  darkQuestion,
  endQuestion,
  leaveQuestion,
  offerQuestion,
  placeOf,
  repositoryQuestion,
  STOPPED,
  settingsOf,
  stopLine,
  stoppedQuestion,
  visionQuestion,
} from "./questions";

/**
 * What the guide says (§13), from what really happened: CodeDen's own fixed words, the same for
 * everyone, and never an agent's. Each line belongs to one moment of the tutorial, so nothing is
 * said before it is true and the conversation reads the same after a reload and on another device.
 */

export interface GuideLine {
  /** Stable, from the moment it belongs to. */
  id: string;
  from: "you" | "den";
  text: string;
  at: number;
}

/** Somebody else's words, an agent's or GitHub's, as a sentence between the guide's own. */
function sentence(words: string): string {
  const text = withoutBidi(words).trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

type Said = { from: GuideLine["from"]; text: string };
const den = (text: string): Said => ({ from: "den", text });
const you = (text: string): Said => ({ from: "you", text });

/** The lines of one moment. The person's own answers are theirs, in the words they picked. */
function saidAt(m: TutorialMoment, t: Tutorial): Said[] {
  switch (m.kind) {
    case "started_over":
      return [you(LABELS.startOver), den(leftBehind(m))];
    case "agreed":
      return [you(LABELS.agree)];
    case "goal_added":
      return [you(m.goal), den("Added, at the top of its goals.")];
    case "vision_kept":
      return [you(LABELS.keepVision)];
    case "repository_created":
      return [
        you(LABELS.create(m.visibility, m.repository)),
        den(`Done. ${m.repository} is yours, with the first commit in it.`),
      ];
    case "repository_connected":
      return [you(LABELS.use(m.repository))];
    case "factory_on":
      return [den(switchedOn(m, t))];
    case "asked":
      return [you(m.text)];
    case "filed":
      return [
        den(
          `That is issue #${m.number} on your GitHub now. A factory works from issues, so you can follow all of it there.`,
        ),
      ];
    case "picked_up":
      return [den("The factory picked it up. An agent reads the app and makes a plan first.")];
    case "building":
      return [den("The plan is made. The agent builds it now, in a copy of its own.")];
    case "reviewing":
      return [
        den(
          `It is built, as pull request #${m.number}. Another agent reviews it before it may go in.`,
        ),
      ];
    case "sent_back":
      return [den("The check found something to fix, so it went back. That is what it is for.")];
    case "merged":
      return [den("It passed, and it is merged. Your app fetches it now.")];
    case "live":
      return [den("Your change is live. Have a look at your app.")];
    case "dropped":
      return [den(`This one won't be built. ${m.reason ? sentence(m.reason) : ""}`.trim())];
    case "dark_on":
      return [
        you(LABELS.goDark),
        den("Nobody has to be here now. The scout is about to read your vision."),
      ];
    case "dark_skipped":
      return [you(LABELS.skipDark)];
    case "scouting":
      return [den("The scout is looking at the app. What it finds becomes an issue, like yours.")];
    case "found":
      return [
        den(
          `It found something by itself: ${withoutBidi(m.title)} (#${m.number}). The factory takes it from here.`,
        ),
      ];
    case "found_nothing":
      return [
        den(
          m.note
            ? `The scout couldn't finish its first look: ${sentence(m.note.replace(/^Closed: /, ""))} It tries again later.`
            : "The scout looked, and found nothing worth doing right now. It looks again later.",
        ),
      ];
    case "left_stopped":
      if (m.others === "started")
        return [you(LABELS.leaveOnlyThis), den("Your own ones are running again.")];
      if (m.others === "stopped")
        return [
          you(LABELS.leaveAll),
          den("Your own ones stay stopped too, until you say go or start them in the full app."),
        ];
      return [you(LABELS.leaveStopped)];
    case "shown_around":
      return [you(LABELS.gotIt)];
    case "removed":
      return [den(`It was removed from CodeDen, so we stop here. ${untouched(t)}`)];
    case "finished":
      return [you(LABELS.finish[m.choice]), den(closing(m, t))];
    case "offered":
    case "app_made":
    case "app_running":
    case "stopped":
    case "resumed":
      // Said with the question that follows.
      return [];
  }
}

/** With the settings it really has, which can be their own. */
function switchedOn(m: Extract<TutorialMoment, { kind: "factory_on" }>, t: Tutorial): string {
  const limits = m.limits ?? settingsOf(t);
  const nothingNew = `starts nothing new after ${budgetOf(limits)} in a day`;
  if (!m.own) return `The factory is on. It works on what you ask for, and ${nothingNew}.`;
  const merges = limits.autoMerge ? "" : ", and you merge what it builds yourself";
  return `The factory is on, with your settings. It ${nothingNew}${merges}.`;
}

const APP_LEFT =
  " Something of its app still runs, and I can't tell which program that is. Look for it in your system's task list and end it there.";

/** Where the earlier try is, for someone who starts over. */
function leftBehind(m: Extract<TutorialMoment, { kind: "started_over" }>): string {
  const places = [
    ...(m.folder ? [`the folder ${placeOf(m.folder)}`] : []),
    ...(m.repository ? [`${m.repository} on GitHub`] : []),
  ];
  const left = m.appLeft ? APP_LEFT : "";
  if (places.length === 0) return `From the beginning, then.${left}`;
  const stopped = m.stopped ? ", and its factory is switched off" : "";
  return `What we made stays yours${stopped}: ${places.join(", and ")}.${left}`;
}

/** What CodeDen did, not what is there: nobody has looked. */
function untouched(t: Tutorial): string {
  const made = t.moments.findLast(
    (m) => m.kind === "repository_created" || m.kind === "repository_connected",
  );
  const repository = made && "repository" in made ? ` or ${made.repository} on GitHub` : "";
  return `That didn't touch the folder ${t.offer.folder}${repository}. Those are yours.`;
}

/** What becomes of it, by how it really stands. */
function closing(
  { choice, now, appLeft }: Extract<TutorialMoment, { kind: "finished" }>,
  t: Tutorial,
): string {
  const budget = budgetOf(settingsOf(t));
  switch (choice) {
    case "keep":
      if (now === "stopped")
        return "Every factory is stopped by the switch in Settings, so this one waits until that is off.";
      return now === "dark"
        ? `It carries on by itself, and starts nothing new after ${budget} in a day. Say stop whenever you like.`
        : "It stays on and builds what you ask for. Say stop whenever you like.";
    case "stop":
      return "It is stopped, and stays that way until you start it again.";
    case "remove":
      return `It is out of CodeDen. ${untouched(t)}${appLeft ? APP_LEFT : ""}`;
    case "real":
      if (now === "stopped") return "This one stays stopped. Let's set up yours.";
      return now === "dark"
        ? `This one keeps working by itself, with a budget of ${budget} a day. Say stop to stop it. Now let's set up yours.`
        : "This one stays on, and builds only what you ask for. Now let's set up yours.";
  }
}

/** The question a moment leads to, as it was asked. */
function asksAt(m: TutorialMoment, t: Tutorial): string | null {
  switch (m.kind) {
    case "offered":
      return offerQuestion(t).text;
    case "app_made":
      return visionQuestion(t).text;
    case "vision_kept":
      if (t.connected) return connectedQuestion(t.connected).text;
      return t.proposal ? repositoryQuestion(t.proposal).text : null;
    case "app_running":
      return askQuestion("running").text;
    case "dropped":
      return askQuestion("running", true).text;
    case "live":
      return darkQuestion(t).text;
    case "dark_skipped":
    case "found":
    case "found_nothing":
      return stopLine(t);
    case "stopped":
      return m.where === "in_den" ? stoppedQuestion(m.others).text : STOPPED;
    case "resumed":
    case "left_stopped":
      return leaveQuestion().text;
    case "shown_around":
      return endQuestion(t).text;
    default:
      return null;
  }
}

/** The id of the question a step asks, which is also the id of its line once it is history. */
export const questionId = (momentId: string) => `${momentId}:asks`;

/** Everything said so far, the questions included; the last question may still be open. */
export function linesOf(t: Tutorial): GuideLine[] {
  return t.moments.flatMap((m, i) => {
    const id = tutorialMomentId(t.id, i);
    const at = Date.parse(m.at);
    const said = saidAt(m, t).map((s, n) => ({ id: n === 0 ? id : `${id}:${n}`, at, ...s }));
    const question = asksAt(m, t);
    return question
      ? [...said, { id: questionId(id), at, from: "den" as const, text: question }]
      : said;
  });
}

/** What is being waited for, said to someone who comes back in the middle of it. */
export function waitingFor(t: Tutorial): string | null {
  const last = t.moments.at(-1)?.kind;
  if (t.step === "change")
    switch (last) {
      case "asked":
        return "Your change is on its way to GitHub.";
      case "filed":
        return "Your change waits for a free agent.";
      case "picked_up":
        return "An agent is still planning your change.";
      case "building":
      case "sent_back":
        return "An agent is still building your change.";
      case "reviewing":
        return "Your change is built, and not merged yet.";
      case "merged":
        return "Your change has merged. The app is fetching it.";
    }
  if (t.step === "scout")
    return last === "scouting" ? "The scout is still looking." : "The scout hasn't started yet.";
  if (t.step === "switch_on") return "Your app is starting.";
  return null;
}
