import type { GithubPr, ItemOf, RawEventEnvelope, Session } from "@codeden/contracts";
import { type PullRequestCommand, pullRequestCommands } from "@codeden/providers";
import { isFactorySession } from "../factory/starter";
import type { FetchedPr } from "./graphql";
import type { GithubStore } from "./store";

/**
 * Which session opened a pull request whose head isn't its branch (§9), such as one an agent
 * opened with `gh pr create` from a branch it made itself.
 */

/** How far this machine's clock and the forge's may be apart. */
const CLOCK_SKEW_MS = 60_000;

/** A shell command of a session, finished or still running. */
export interface RanCommand {
  sessionId: string;
  item: Extract<ItemOf<"tool_call">, { toolKind: "command" }>;
}

/**
 * The session that opened `pr`, or null. A missing link is a small nuisance; a wrong one ends
 * another session's work, so anything unclear links nothing. Text in a transcript is never enough,
 * because an issue, a web page or someone else's pull request can put any text there:
 *
 * - the account CodeDen uses opened it, it is still open, and the forge says when;
 * - exactly one of the project's sessions, of any kind, ran a command around then that may have
 *   opened it (`mayOpen`), so a second session that tried the same one means no link;
 * - one of that session's commands proves it (`proves`);
 * - that session is an agent's (a merge ends the session), and not the factory's, which finds its
 *   builders' pull requests by their branch and must not take up another one.
 */
export function openingSession(
  store: GithubStore,
  projectId: string,
  { node, viewer }: FetchedPr,
): string | null {
  if (node.state !== "OPEN" || !viewer) return null;
  if (node.author?.login.toLowerCase() !== viewer.toLowerCase()) return null;
  const created = Date.parse(node.createdAt);
  const sessions = new Map(store.projectSessions(projectId).map((s) => [s.id, s]));
  const found = store
    .commandsDuring(
      [...sessions.keys()],
      new Date(created - CLOCK_SKEW_MS).toISOString(),
      new Date(created + CLOCK_SKEW_MS).toISOString(),
    )
    .flatMap(({ sessionId, item }) =>
      pullRequestCommands(item.command)
        .filter((command) => mayOpen(command, node) && !openedAnother(item, command, node))
        .map((command) => ({ sessionId, item, command })),
    );
  const session = sessions.get(found[0]?.sessionId ?? "");
  if (!session || found.some((f) => f.sessionId !== session.id)) return null;
  if (session.role !== "agent" || isFactorySession(session)) return null;
  if (Date.parse(session.createdAt) > created) return null;
  return found.some((f) => proves(f.item, f.command, node, session)) ? session.id : null;
}

type OpenedPr = Pick<FetchedPr["node"], "url" | "headRefName">;

/** Nothing the command names says it is another pull request. */
function mayOpen(command: PullRequestCommand, pr: OpenedPr): boolean {
  const repo = address(pr.url.replace(/\/pulls?\/\d+$/, ""));
  if (command.repo && !`/${repo}`.endsWith(`/${address(command.repo)}`)) return false;
  return !command.head || command.head === pr.headRefName;
}

/**
 * The command ended, names no branch and printed only other pull requests' URLs, so it opened one
 * of those. One that names this branch still counts: it may have listed the others.
 */
function openedAnother(item: RanCommand["item"], command: PullRequestCommand, pr: OpenedPr) {
  const text = item.output?.text ?? "";
  if (item.status === "in_progress" || command.head) return false;
  return !printed(text, pr.url) && printsAnother(text, pr.url);
}

/**
 * The command printed this pull request's URL; or it succeeded, printed no other one's, and names
 * its head branch, in this repository: by name, or by staying in the folder the session works in
 * (an earlier command may have left it, which another repository's URL gives away).
 */
function proves(
  item: RanCommand["item"],
  command: PullRequestCommand,
  pr: OpenedPr,
  session: Session,
): boolean {
  const text = item.output?.text ?? "";
  if (printed(text, pr.url)) return true;
  if (item.status !== "completed" || item.exitCode || printsAnother(text, pr.url)) return false;
  const root = folder(session.worktreePath ?? session.cwd);
  const here = [item.cwd ?? root, ...command.moves].every((f) => folder(f) === root);
  return command.head === pr.headRefName && (command.repo !== null || here);
}

const folder = (path: string) => path.replace(/(?<=.)[\\/]+$/, "");

/** `host/owner/repo` of a repository's address, or as much of it as its name gives. */
function address(repo: string): string {
  return repo
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, "")
    .replace(/^[^/@]*@/, "")
    .replace(":", "/")
    .replace(/(\.git)?\/*$/, "");
}

/** `url` is in `text`, and isn't the start of a longer one (`/pull/7` in `/pull/71`). */
function printed(text: string, url: string): boolean {
  const from = text.toLowerCase().split(url.toLowerCase());
  return from.slice(1).some((rest) => !/^\d/.test(rest));
}

const PR_URL = /https?:\/\/[^\s"'<>/]+(?:\/[\w.~-]+){2,}?\/pulls?\/\d+/gi;

/** A pull request's URL other than `url` is in `text`. The API's address of the same one isn't. */
function printsAnother(text: string, url: string): boolean {
  const page = (u: string) =>
    u
      .toLowerCase()
      .replace(/^(https?:\/\/)(?:api\.)?([^/]+)(?:\/api\/v\d+)?\/repos\//, "$1$2/")
      .replace(/\/pulls\/(\d+)$/, "/pull/$1");
  return (text.match(PR_URL) ?? []).some((found) => page(found) !== page(url));
}

/** Ages of an unowned pull request at which its session is looked for. */
const LOOKUP_AGES_MS = [0, 1, 5, 15, 60].map((minutes) => minutes * 60_000);

/**
 * When to look for the session of a pull request nobody owns: when it is first seen, then a few
 * times in its first hour (the command that opened it may still be running, for example waiting
 * for the checks). An older one gets a single look per server start.
 */
export class PrLookups {
  /** Looks taken so far, as a position in `LOOKUP_AGES_MS`, by the pull request's URL. */
  private readonly taken = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  due(pr: { url: string; createdAt: string | null }): boolean {
    return this.passed(pr) > (this.taken.get(pr.url) ?? 0);
  }

  /** Count these looks. One without the account that read it couldn't tell, so it doesn't count. */
  take(fetched: FetchedPr[]): void {
    for (const { node, viewer } of fetched) {
      if (viewer) this.taken.set(node.url, this.passed(node));
    }
  }

  private passed({ createdAt }: { createdAt: string | null }): number {
    // A clock behind the forge's still takes the first look.
    const age = Math.max(0, this.now() - Date.parse(createdAt ?? ""));
    return LOOKUP_AGES_MS.filter((at) => !(age < at)).length;
  }
}

/** How old a pull request is when finding its session is no longer news: past the last look. */
const OLD_NEWS_MS = 2 * 60 * 60_000;

/** `session` opened `pr` so long before `at` that saying so then is no news. */
export function isOldNews(pr: GithubPr, session: Session, at: string): boolean {
  if (!pr.createdAt) return false;
  const created = Date.parse(pr.createdAt);
  return created >= Date.parse(session.createdAt) && Date.parse(at) - created > OLD_NEWS_MS;
}

/**
 * The ids of the pull requests a batch of events links to the session that opened them a while ago
 * (before CodeDen could tell, or while it was off). The user and the agent have moved on, so
 * nothing in the batch about them notifies or wakes anyone: it is the state they were already in.
 */
export function linkedLate(
  events: RawEventEnvelope[],
  sessionOf: (id: string) => Session | undefined,
): Set<string> {
  const late = new Set<string>();
  for (const e of events) {
    if (e.type !== "pr.opened" && e.type !== "pr.updated") continue;
    const { pr, changes } = e.payload as { pr: GithubPr; changes?: string[] };
    // `imported`: an old one seen for the first time.
    if (changes && !changes.includes("sessionId") && !changes.includes("imported")) continue;
    const session = pr.sessionId ? sessionOf(pr.sessionId) : undefined;
    if (session && isOldNews(pr, session, e.ts)) late.add(pr.id);
  }
  return late;
}
