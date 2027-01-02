import { agentEventToNewEvent, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GithubFactoryPort } from "../src/services/factory/github-port";
import { FACTORY_STARTER } from "../src/services/factory/starter";
import { prReviewInboxId } from "../src/services/github/review-inbox";
import { deriveGithubNotices } from "../src/services/orchestration/github-notices";
import { deriveNotices } from "../src/services/orchestration/notices";
import { Outbox } from "../src/services/sessions/outbox";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/** PRs an agent opened itself, from another branch than its session's (§9 "Session linkage"). */

let env: GithubEnv;
const P = "p-gh";
const START = Date.parse("2026-11-10T09:00:00Z");
const MINUTE = 60_000;
const url = (n: number) => `https://github.com/acme/widgets/pull/${n}`;
const linked = (n: number) => env.service.data.pr(P, n)?.sessionId ?? null;
const at = (ms: number) => vi.setSystemTime(START + ms);
const settle = () => new Promise((r) => setTimeout(r, 20));
/** Polls by count, since the clock stands still here. */
async function waitUntil(done: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await settle();
  expect(done()).toBe(true);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  env = createGithubEnv();
  await env.service.syncNow(P); // the silent first import
  env.service.start({ sync: false });
});
afterEach(async () => {
  await env.close();
  vi.useRealTimers();
});

const session = (patch: Partial<Session> = {}) =>
  env.addSession({ createdAt: new Date(START - MINUTE).toISOString(), ...patch });

let runs = 0;
/**
 * One finished turn of `s` with a command that ran from `from` (ms after the start) for 5 s, and
 * ended with `status`; `in_progress`: both still run.
 */
function ran(
  s: Session,
  command: string,
  text: string,
  from: number,
  status: "completed" | "failed" | "in_progress" = "completed",
) {
  const to = from + 5_000;
  const ids = { threadId: "t1", turnId: `u${++runs}` };
  const item = {
    id: `c${runs}`,
    kind: "tool_call",
    toolKind: "command",
    toolName: "Bash",
  } as const;
  const push = (event: Parameters<typeof agentEventToNewEvent>[1]) =>
    env.store.append([agentEventToNewEvent(s.id, event)]);
  at(from);
  push({ type: "thread.started", thread: { id: "t1" } });
  push({ type: "turn.started", ...ids });
  push({ type: "item.started", ...ids, item: { ...item, command, status: "in_progress" } });
  if (status === "in_progress") return;
  at(to);
  const output = { text, truncated: false };
  push({ type: "item.completed", ...ids, item: { ...item, command, output, status } });
  push({ type: "turn.completed", ...ids });
  // As a finished turn leaves the session.
  env.repo.update(s.id, (x) => ({ ...x, status: "idle" }));
}

/** A PR GitHub says was created at `ms` after the start. */
const opened = (head: string, ms: number, author = "octo") =>
  env.gh.addPr(head, { author, createdAt: new Date(START + ms).toISOString() }).number;

/** The PR merged or was closed on GitHub at `ms` after the start. */
const settled = (n: number, ms: number, merged: boolean) =>
  env.gh.touch(n, (i) => {
    const when = new Date(START + ms).toISOString();
    Object.assign(i, { state: "closed", closedAt: when });
    if (merged) Object.assign(i.pr ?? {}, { merged, mergedAt: when });
  });

const ISSUE = { number: 1, url: "https://github.com/acme/widgets/issues/1" };

const create = (head: string) =>
  `git push -q fork HEAD && gh pr create --head octo:${head} | tail -1`;

describe("PRs an agent opened from another branch", () => {
  it("links the session whose command opened it, and keeps its branch", async () => {
    const s = session();
    const n = opened("feature/own-name", 2_000);
    // The URL is cut off by `tail`: the head branch and the time say which PR it is.
    ran(s, create("feature/own-name"), "hint", 0);
    const byUrl = opened("feature/pushed", 32_000);
    ran(s, "bash -lc 'gh pr create --fill'", `${url(byUrl)}\n`, 30_000);
    const byApi = opened("feature/api", 62_000);
    ran(s, "gh api repos/acme/widgets/pulls -f title=x -f head=feature/api", "{}", 60_000);
    const short = opened("feature/short", 92_000);
    ran(
      s,
      "gh -R acme/widgets pr create -H octo:feature/short -b '-Refactor' | tail -1",
      "",
      90_000,
    );
    const inFolder = opened("feature/folder", 122_000);
    ran(s, `cd ${env.dir} && ${create("feature/folder")}`, "", 120_000);
    // It failed later on, after it had opened the PR.
    const failed = opened("feature/failed", 152_000);
    ran(s, "gh pr create --fill && gh pr checks", url(failed), 150_000, "failed");
    await env.service.syncNow(P);
    expect([n, byUrl, byApi, short, inFolder, failed].map(linked)).toEqual(Array(6).fill(s.id));
    await waitUntil(() => env.inbox.find(prReviewInboxId(P, byUrl)) !== undefined);
    expect(env.inbox.find(prReviewInboxId(P, n))).toMatchObject({ sessionId: s.id });
    expect(env.repo.get(s.id).branch).toBe(s.branch);
  });

  it("doesn't link a PR that was only seen, or one this account or session didn't open", async () => {
    const s = session();
    const seen = [
      `gh pr view 1; gh pr list`,
      `echo "gh pr create --head feature/x" && gh pr view 1`,
      `cat > notes.md <<'EOF'\ngh pr create --head feature/x\nEOF`,
      `gh pr create --help; gh api repos/acme/widgets/pulls/1`,
      `gh pr create -R acme/gadgets --head feature/x`,
      `gh pr create --head feature/y`,
    ];
    const n = opened("feature/x", 2_000);
    for (const command of seen) ran(s, command, url(n), 0);
    // Another account's PR, whatever the command says.
    const stranger = opened("feature/s", 2_000, "mallory");
    ran(s, create("feature/s"), url(stranger), 0);
    // "A pull request already exists": older than the command.
    const existing = opened("feature/e", -10 * MINUTE);
    ran(
      session({ createdAt: new Date(START - 20 * MINUTE).toISOString() }),
      create("feature/e"),
      url(existing),
      0,
    );
    // Older than the session.
    const before = opened("feature/b", 2_000);
    ran(session({ createdAt: new Date(START + 3_000).toISOString() }), create("feature/b"), "", 0);
    // Two sessions qualify.
    const both = opened("feature/2", 2_000);
    ran(s, create("feature/2"), "", 0);
    ran(session(), create("feature/2"), "", 0);
    // A project manager would be stopped by the merge.
    const pm = opened("feature/pm", 2_000);
    ran(session({ role: "pm" }), create("feature/pm"), "", 0);
    await env.service.syncNow(P);
    expect([n, stranger, existing, before, both, pm].map(linked)).toEqual(Array(6).fill(null));
  });

  it("links nobody while another session of any kind may have opened it", async () => {
    // The one that opened it still waits for the checks; the other's attempt failed or came second.
    const running = opened("feature/run", 2_000);
    ran(session(), `${create("feature/run")} && gh pr checks --watch`, "", 0, "in_progress");
    ran(session(), create("feature/run"), "", 0);
    const pms = opened("feature/pms", 2_000);
    ran(session({ role: "pm" }), create("feature/pms"), url(pms), 0);
    ran(session(), create("feature/pms"), "", 0);
    const builders = opened("feature/builder", 2_000);
    ran(session({ startedBy: FACTORY_STARTER }), create("feature/builder"), url(builders), 0);
    ran(session(), create("feature/builder"), "", 0);
    await env.service.syncNow(P);
    expect([running, pms, builders].map(linked)).toEqual([null, null, null]);
  });

  it("links two sessions that opened a PR in the same minute, each to its own", async () => {
    const [s, other] = [session(), session()];
    const [a, b] = [opened("feature/one", 2_000), opened("feature/two", 3_000)];
    ran(s, "gh pr create --fill", url(a), 0);
    ran(other, "gh pr create --fill", url(b), 0);
    await env.service.syncNow(P);
    expect([a, b].map(linked)).toEqual([s.id, other.id]);
  });

  it("counts a command a crash cut off only until its turn was closed", async () => {
    const crashed = session();
    const during = opened("feature/during", 2_000);
    ran(crashed, "gh pr create --fill", "", 0, "in_progress");
    ran(session(), create("feature/during"), "", 0);
    at(10_000);
    env.repo.closeOrphanedTurns(crashed.id);
    // The session goes on, with a turn running when the next PR is opened.
    const after = opened("feature/after", 302_000);
    ran(crashed, "pnpm test", "", 300_000, "in_progress");
    const s = session();
    ran(s, create("feature/after"), "", 300_000);
    await env.service.syncNow(P);
    expect([during, after].map(linked)).toEqual([null, s.id]);
  });

  it("doesn't link by branch a command that printed another repository's PR", async () => {
    const s = session();
    const n = opened("feature/x", 2_000);
    // Run after a `cd` in an earlier call.
    ran(s, "gh pr create --head feature/x", "https://github.com/acme/gadgets/pull/7", 0);
    const api = opened("feature/api", 32_000);
    const address = `https://api.github.com/repos/acme/widgets/pulls/${api}`;
    ran(s, "gh api repos/acme/widgets/pulls -f head=feature/api --jq .url", address, 30_000);
    await env.service.syncNow(P);
    expect([n, api].map(linked)).toEqual([null, s.id]);
  });

  it("doesn't link a PR opened by hand after the command failed or never ran", async () => {
    const s = session();
    const [failed, skipped, web] = ["failed", "skipped", "web"].map((b) => opened(b, 2_000));
    ran(s, "gh pr create --head failed", "error connecting", 0, "failed");
    ran(s, "false && gh pr create --head skipped", "", 0, "failed");
    ran(s, "gh pr create --head web --web", "Opening in your browser", 0);
    await env.service.syncNow(P);
    expect([failed, skipped, web].map((n) => linked(n as number))).toEqual([null, null, null]);
  });

  it("doesn't link by branch a command that may be for another repository", async () => {
    const s = session();
    const n = opened("feature/x", 2_000);
    for (const command of [
      "GH_REPO=acme/gadgets gh pr create --head feature/x",
      "export GH_REPO=acme/gadgets; gh pr create --head feature/x",
      'gh pr create -R "$REPO" --head feature/x',
      "cd ../gadgets && gh pr create --head feature/x",
      "GH_HOST=ghe.example.com gh pr create -R acme/widgets --head feature/x",
      "gh pr create -R ghe.example.com/acme/widgets --head feature/x",
    ])
      ran(s, command, "", 0);
    await env.service.syncNow(P);
    expect(linked(n)).toBeNull();
  });

  it("leaves a PR with the session it has, and a factory builder's other PRs alone", async () => {
    const owner = session({ branch: "feature/owned" });
    const n = opened("feature/owned", 2_000);
    ran(session(), create("feature/owned"), url(n), 0);
    const builder = session({ startedBy: FACTORY_STARTER });
    const extra = opened("feature/extra", 2_000);
    ran(builder, create("feature/extra"), url(extra), 0);
    await env.service.syncNow(P);
    expect([linked(n), linked(extra)]).toEqual([owner.id, null]);
    const port = new GithubFactoryPort(env.service);
    expect(port.prForSession(P, builder.id, builder.branch)).toBeNull();
  });

  it("completes a session with two PRs when the last one merges", async () => {
    env.gh.addIssue({ title: "Bug" });
    const s = session({ issue: ISSUE });
    const [a, b] = [opened("feature/a", 2_000), opened("feature/b", 3_000)];
    for (const n of [a, b]) env.gh.touch(n, (i) => Object.assign(i, { body: "Fixes #1" }));
    ran(s, `${create("feature/a")}; ${create("feature/b")}`, "", 0);
    await env.service.syncNow(P);
    await settle();
    const shown = env.repo.get(s.id).pr?.number;
    env.gh.touch(shown === a ? b : a, (i) => {
      i.title = "Renamed";
    });
    await env.service.syncNow(P);
    await settle();
    expect(env.repo.get(s.id).pr?.number).toBe(shown);

    const other = shown === a ? b : a;
    await env.service.mergePr(`${P}:${shown}`, { method: "squash" });
    await settle();
    expect(env.repo.get(s.id)).toMatchObject({
      status: "idle",
      pr: { number: other, state: "open" },
    });
    expect(env.runnerCalls).toEqual([]);
    expect(env.gh.issues.get(1)?.comments).toEqual([]);
    expect(env.inbox.find(prReviewInboxId(P, other))?.status).toBe("open");

    await env.service.mergePr(`${P}:${other}`, { method: "squash" });
    await waitUntil(() => env.repo.get(s.id).status === "completed");
    expect(env.repo.get(s.id).pr).toMatchObject({ number: other, state: "merged" });
    await waitUntil(() => env.gh.issues.get(1)?.comments.length === 1);
  });

  it("names the last of two PRs merged together, once", async () => {
    env.gh.addIssue({ title: "Bug" });
    const s = session({ issue: ISSUE });
    const [a, b] = [opened("feature/a", 2_000), opened("feature/b", 3_000)];
    for (const n of [a, b]) env.gh.touch(n, (i) => Object.assign(i, { body: "Fixes #1" }));
    ran(s, `${create("feature/a")}; ${create("feature/b")}`, "", 0);
    await env.service.syncNow(P);
    settled(a, 20_000, true);
    settled(b, 10_000, true);
    await env.service.syncNow(P);
    await waitUntil(() => env.repo.get(s.id).status === "completed");
    await settle();
    expect(env.gh.issues.get(1)?.comments.map((c) => c.body)).toEqual([
      expect.stringContaining(`Resolved by #${a}`),
    ]);
  });

  it("completes a session whose other PR is closed after the merge", async () => {
    const s = session();
    const [a, b] = [opened("feature/a", 2_000), opened("feature/b", 3_000)];
    ran(s, `${create("feature/a")}; ${create("feature/b")}`, "", 0);
    await env.service.syncNow(P);
    settled(a, 10_000, true);
    await env.service.syncNow(P);
    await settle();
    expect(env.repo.get(s.id).status).toBe("idle");
    settled(b, 20_000, false);
    await env.service.syncNow(P);
    await waitUntil(() => env.repo.get(s.id).status === "completed");
  });

  it("goes on with its issue after a side PR merged, and with messages still queued", async () => {
    env.gh.addIssue({ title: "Bug" });
    const s = session({ issue: ISSUE });
    const side = opened("feature/flaky-test", 2_000);
    ran(s, create("feature/flaky-test"), "", 0);
    await env.service.syncNow(P);
    settled(side, 10_000, true);
    await env.service.syncNow(P);
    await settle();
    expect(env.repo.get(s.id)).toMatchObject({ status: "idle", pr: { state: "merged" } });

    const main = opened(s.branch as string, 20_000);
    await env.service.syncNow(P);
    new Outbox(env.db.db, env.store).push(s.id, { text: "One more thing", attachments: [] });
    settled(main, 30_000, true);
    await env.service.syncNow(P);
    await waitUntil(() => env.gh.issues.get(1)?.comments.length === 1);
    expect(env.gh.issues.get(1)?.comments[0]?.body).toContain(`Resolved by #${main}`);
    expect(env.repo.get(s.id).status).toBe("idle");
    expect(env.runnerCalls).toEqual([]);
  });

  it("repairs a PR from days ago once, without notifying", async () => {
    const s = session();
    const n = opened("feature/old", 2_000);
    // Known to CodeDen for days with no session, as before this rule.
    const lookup = vi.spyOn(env.service.data, "commandsDuring").mockReturnValue([]);
    await env.service.syncNow(P);
    ran(s, create("feature/old"), url(n), 0);
    lookup.mockRestore();
    // CodeDen was off meanwhile: the checks passed, and another PR was opened.
    env.gh.touch(n, (i) =>
      i.pr?.checks.push({ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }),
    );
    const unseen = opened("feature/unseen", 32_000);
    ran(s, create("feature/unseen"), "", 30_000);
    at(3 * 24 * 60 * MINUTE);
    const looks = vi.spyOn(env.service.data, "commandsDuring");
    const mark = env.events.length;
    for (let i = 0; i < 6; i++) await env.service.syncNow(P);
    await waitUntil(() => env.inbox.find(prReviewInboxId(P, n))?.status === "open");
    expect([n, unseen].map(linked)).toEqual([s.id, s.id]);
    expect(looks).toHaveBeenCalledTimes(2);
    const batch = env.events.slice(mark);
    expect(batch.map((e) => e.type)).toEqual(
      expect.arrayContaining(["pr.checks_passed", "pr.opened"]),
    );
    // Toasts, desktop and phone notifications follow `inbox.created` only.
    const inbox = batch.filter((e) => e.type.startsWith("inbox."));
    expect(inbox.map((e) => e.type)).toEqual(["inbox.updated", "inbox.updated"]);
    // Nor is the PM of a session it started woken for them.
    const byPm = (id: string) => ({ ...env.repo.get(id), startedBy: { kind: "pm" as const } });
    const wakes = [
      ...deriveGithubNotices(batch, byPm),
      ...deriveNotices(batch, { session: byPm, finalMessage: () => null, oldPr: () => true }),
    ];
    expect(wakes.filter((w) => w.wake)).toEqual([]);
  });

  it("looks for the session of an unowned PR a few times, not on every poll", async () => {
    opened("feature/human", 0);
    const looks = vi.spyOn(env.service.data, "commandsDuring");
    for (let minute = 0; minute < 180; minute += 3) {
      at(minute * MINUTE);
      await env.service.syncNow(P);
    }
    expect(looks).toHaveBeenCalledTimes(5);
  });
});
