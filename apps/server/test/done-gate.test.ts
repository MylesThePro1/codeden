import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentEventToNewEvent,
  DONE_GATE_NOTICE,
  DoneGateData,
  type GithubIssue,
  type GithubPr,
  type ItemOf,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerPort } from "../src/services/runner-port";
import {
  doneGateApplies,
  missingDoneGateEvidence,
  touchesNamedPath,
} from "../src/services/sessions/done-gate";
import { DoneGateLoop } from "../src/services/sessions/done-gate-loop";
import { sampleSession } from "./helpers";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

const ts = "2026-12-01T10:00:00.000Z";

let dir: string;

const linked: Session = {
  ...sampleSession,
  projectId: "p1",
  issue: { number: 12, url: "https://github.com/acme/codeden/issues/12" },
};

function writeConfig(value: unknown): void {
  mkdirSync(join(dir, ".codeden"), { recursive: true });
  writeFileSync(
    join(dir, ".codeden", "project.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-done-gate-"));
});

afterEach(async () => {
  await removeTree(dir);
});

describe("doneGateApplies", () => {
  it("reads doneGate from the project's own .codeden/project.json", () => {
    writeConfig({ doneGate: false });
    expect(doneGateApplies(linked, dir)).toBe(false);
    writeConfig({ doneGate: true });
    expect(doneGateApplies(linked, dir)).toBe(true);
  });

  it("defaults on when the file, key or config is missing, and never gates without a path", () => {
    expect(doneGateApplies(linked, dir)).toBe(true);
    writeConfig({});
    expect(doneGateApplies(linked, dir)).toBe(true);
    writeConfig("{ broken");
    expect(doneGateApplies(linked, dir)).toBe(true);
    expect(doneGateApplies(linked, null)).toBe(false);
    expect(doneGateApplies(linked, undefined)).toBe(false);
  });

  it("never gates a session that is not eligible", () => {
    writeConfig({});
    expect(doneGateApplies({ ...linked, issue: null }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, role: "pm" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, role: "orchestrator" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, autonomy: "read_only" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, startedBy: { kind: "pm", id: "factory" } }, dir)).toBe(
      false,
    );
  });
});

describe("missingDoneGateEvidence (#577)", () => {
  const open = { state: "open" };
  const tests = "pnpm test passed";

  it("names everything a done claim without a PR, changes or tests is missing", () => {
    expect(
      missingDoneGateEvidence({
        pr: null,
        changedPaths: [],
        issuePaths: [],
        tests: null,
      }),
    ).toEqual([
      "no pull request is open yet",
      "no changes",
      "no test evidence: run the tests and call finish with `tests`, or let the project checks pass",
    ]);
  });

  it("fails an empty diff as no changes", () => {
    expect(missingDoneGateEvidence({ pr: open, changedPaths: [], issuePaths: [], tests })).toEqual([
      "no changes",
    ]);
  });

  it("fails a diff that touches none of the paths the issue names, listing them", () => {
    expect(
      missingDoneGateEvidence({
        pr: open,
        changedPaths: ["src/other.ts"],
        issuePaths: ["apps/web/src/app.tsx", "docs/DESIGN.md"],
        tests,
      }),
    ).toEqual([
      "the diff touches none of the paths the issue names: apps/web/src/app.tsx, docs/DESIGN.md",
    ]);
  });

  it("passes with an open PR, a diff touching a named path and test evidence", () => {
    expect(
      missingDoneGateEvidence({
        pr: open,
        changedPaths: ["apps/web/src/app.tsx", "README.md"],
        issuePaths: ["apps/web/src", "README.md"],
        tests,
      }),
    ).toEqual([]);
  });

  it("matches a named folder's files and a bare file name anywhere in the diff", () => {
    expect(touchesNamedPath("apps/web/src/app.tsx", "apps/web/src")).toBe(true);
    expect(touchesNamedPath("docs/README.md", "README.md")).toBe(true);
    expect(touchesNamedPath("docs/README.md", "src/README.md")).toBe(false);
  });
});

describe("DoneGateLoop (#578)", () => {
  let env: GithubEnv;
  let loop: DoneGateLoop;
  let sent: Array<{ sessionId: string; input: UserInput }>;
  let changedPaths: string[];
  let issueRow: GithubIssue;
  let prRows: Map<number, GithubPr>;
  let logs: string[];
  /** `fromRef` of every `git.diff` the gate asked for. */
  let diffs: string[];

  const HEAD = "abc1234def5678";
  const PR: NonNullable<Session["pr"]> = {
    number: 7,
    url: "https://github.com/acme/widgets/pull/7",
    state: "open",
    title: "Fix the app",
  };

  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: async (command: { name: string; fromRef?: string }) => {
      if (command.name === "git.mergeBase") return { sha: "fork000" };
      if (command.name === "git.diff") {
        diffs.push(command.fromRef ?? "");
        return {
          diff: "",
          files: changedPaths.map((path) => ({
            path,
            status: "modified",
            additions: 1,
            deletions: 1,
            binary: false,
          })),
        };
      }
      return {};
    },
  } as unknown as RunnerPort;

  const prOf = (sessionId: string, patch: Partial<GithubPr> = {}): GithubPr => ({
    id: `p-gh:7`,
    projectId: env.githubProject.id,
    number: 7,
    title: "Fix the app",
    state: "open",
    url: "https://github.com/acme/widgets/pull/7",
    author: "me",
    headBranch: "codeden/task-1",
    baseBranch: "main",
    headSha: HEAD,
    checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
    reviewDecision: "none",
    reviews: [],
    mergeable: "mergeable",
    linkedIssues: [12],
    commits: [],
    sessionId,
    createdAt: null,
    updatedAt: ts,
    mergedAt: null,
    closedAt: null,
    ...patch,
  });

  /** A gated session with a root thread and one turn, as a running session has. */
  function gateSession(patch: Partial<Session> = {}): Session {
    const session = env.addSession({
      issue: { number: 12, url: "https://github.com/acme/widgets/issues/12" },
      rootThreadId: "t1",
      result: { outcome: "success", summary: "Did it", tests: "pnpm test passed", at: ts },
      ...patch,
    });
    const a = (e: Parameters<typeof agentEventToNewEvent>[1]) =>
      agentEventToNewEvent(session.id, e);
    env.store.append([
      a({ type: "thread.started", thread: { id: "t1" } }),
      a({ type: "turn.started", threadId: "t1", turnId: "u1" }),
    ]);
    return env.repo.get(session.id);
  }

  function cards(sessionId: string): Array<{ item: ItemOf<"notice">; data: DoneGateData }> {
    const session = env.repo.get(sessionId);
    return env.repo.rootItems(session, ["notice"]).flatMap((item) => {
      if (item.kind !== "notice" || item.code !== DONE_GATE_NOTICE) return [];
      const parsed = DoneGateData.safeParse(item.data);
      return parsed.success ? [{ item, data: parsed.data }] : [];
    });
  }

  function opened(sessionId: string, headSha = HEAD): void {
    const pr = prOf(sessionId, { headSha });
    prRows.set(pr.number, pr);
    env.store.append([{ type: "pr.opened", sessionId, payload: { pr } }]);
  }

  function pushed(sessionId: string, headSha: string): void {
    const pr = prOf(sessionId, { headSha });
    prRows.set(pr.number, pr);
    env.store.append([{ type: "pr.updated", sessionId, payload: { pr, changes: ["headSha"] } }]);
  }

  /** Let the gate's scheduled `pr` handlers and their runner request settle. */
  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  beforeEach(() => {
    env = createGithubEnv();
    mkdirSync(env.githubProject.path, { recursive: true });
    sent = [];
    changedPaths = ["src/app.tsx"];
    logs = [];
    diffs = [];
    prRows = new Map();
    issueRow = {
      projectId: env.githubProject.id,
      number: 12,
      title: "Fix the app",
      state: "open",
      url: "https://github.com/acme/widgets/issues/12",
      labels: [],
      author: "me",
      body: "The fix belongs in `src/app.tsx`.",
      comments: 0,
      createdAt: null,
      updatedAt: ts,
      closedAt: null,
      sessionIds: [],
    };
    loop = new DoneGateLoop({
      store: env.store,
      repo: env.repo,
      project: (id) => (id === env.githubProject.id ? env.githubProject : undefined),
      issue: (projectId, number) =>
        projectId === env.githubProject.id && number === 12 ? issueRow : undefined,
      pr: (projectId, number) =>
        projectId === env.githubProject.id ? prRows.get(number) : undefined,
      runnerOf: () => runner,
      send: async (sessionId, input) => {
        sent.push({ sessionId, input });
      },
      log: (message) => logs.push(message),
    });
    loop.start();
  });

  afterEach(async () => {
    loop.stop();
    await env.close();
  });

  it("records the passing verdict on pr.opened and never gates the same head twice", async () => {
    const session = gateSession({ pr: PR });
    opened(session.id);

    const card = await waitUntil(() => cards(session.id)[0]);
    expect(card.item.message).toBe("gate: passed at abc1234");
    expect(card.data).toEqual({
      outcome: "passed",
      headSha: HEAD,
      round: 0,
      maxRounds: 3,
      missing: [],
    });
    // The branch is diffed from its merge base with main, not from main's current tip.
    expect(diffs).toEqual(["fork000"]);
    expect(sent).toEqual([]);

    opened(session.id);
    await flush();
    expect(cards(session.id)).toHaveLength(1);
    expect(sent).toEqual([]);

    // A title edit is not a new verdict.
    env.store.append([
      {
        type: "pr.updated",
        sessionId: session.id,
        payload: { pr: prOf(session.id, { title: "Renamed" }), changes: ["title"] },
      },
    ]);
    await flush();
    expect(cards(session.id)).toHaveLength(1);
  });

  it("gates a draft PR only once it is marked ready", async () => {
    const session = gateSession({ pr: { ...PR, state: "draft" } });
    const draft = prOf(session.id, { state: "draft" });
    prRows.set(draft.number, draft);
    env.store.append([{ type: "pr.opened", sessionId: session.id, payload: { pr: draft } }]);
    await flush();
    expect(cards(session.id)).toEqual([]);

    const ready = prOf(session.id, { state: "open" });
    prRows.set(ready.number, ready);
    env.store.append([
      { type: "pr.updated", sessionId: session.id, payload: { pr: ready, changes: ["state"] } },
    ]);
    const card = await waitUntil(() => cards(session.id)[0]);
    expect(card.data).toMatchObject({ outcome: "passed", headSha: HEAD });
  });

  it("runs the pr.opened gate and a finish together without a duplicate or bypassed verdict", async () => {
    const session = gateSession({ pr: PR, result: null });
    opened(session.id);
    expect(
      await loop.finish(session.id, { outcome: "success", tests: "pnpm test passed" }),
    ).toBeNull();
    await flush();
    expect(cards(session.id).map((c) => c.data.outcome)).toEqual(["passed"]);
    expect(sent).toEqual([]);
  });

  it("sends the missing evidence back, caps at three failed rounds and escalates to the inbox", async () => {
    const session = gateSession({ pr: PR, result: null });
    opened(session.id, "c1111111aaaa");

    const first = await waitUntil(() => cards(session.id)[0]);
    expect(first.data).toMatchObject({
      outcome: "failed",
      headSha: "c1111111aaaa",
      round: 1,
      maxRounds: 3,
    });
    expect(first.item.message).toContain("gate: failed at c111111");
    expect(first.item.message).toContain("no test evidence");
    const firstSend = await waitUntil(() => sent[0]);
    expect(firstSend.input.from).toBe("codeden");
    expect(firstSend.input.text).toContain("- no test evidence");

    pushed(session.id, "c2222222bbbb");
    const second = await waitUntil(() => cards(session.id)[1]);
    expect(second.data).toMatchObject({
      outcome: "failed",
      headSha: "c2222222bbbb",
      round: 2,
    });
    await waitUntil(() => sent[1]);

    pushed(session.id, "c3333333cccc");
    const third = await waitUntil(() => cards(session.id)[2]);
    expect(third.data).toMatchObject({
      outcome: "cap_reached",
      headSha: "c3333333cccc",
      round: 3,
    });
    expect(third.item.message).toContain("escalated to the inbox");
    expect(sent).toHaveLength(2);

    const inbox = await waitUntil(() =>
      env.inbox.list().find((item) => item.title.startsWith("Done gate failed after 3 rounds")),
    );
    expect(inbox).toMatchObject({
      kind: "message",
      notify: "failure",
      projectId: env.githubProject.id,
      sessionId: session.id,
    });
    expect(inbox.body).toContain("no test evidence");

    // After the cap, a newer commit is not gated again.
    pushed(session.id, "c4444444dddd");
    await flush();
    expect(cards(session.id)).toHaveLength(3);
    expect(sent).toHaveLength(2);
  });

  it("never gates a session without a linked issue or with the project's gate off", async () => {
    const noIssue = gateSession({ issue: null, pr: PR });
    opened(noIssue.id);
    await flush();
    expect(cards(noIssue.id)).toEqual([]);
    expect(sent).toEqual([]);

    writeConfigTo(env.githubProject.path, { doneGate: false });
    const optedOut = gateSession({ pr: PR });
    opened(optedOut.id);
    await flush();
    expect(cards(optedOut.id)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses a finish with no open PR and passes it once the PR is open", async () => {
    const session = gateSession({ pr: null, result: null });

    const refusal = await loop.finish(session.id, {
      outcome: "success",
      tests: "pnpm test passed",
    });
    expect(refusal).toContain("no pull request is open yet");
    expect(cards(session.id)[0]?.data).toMatchObject({
      outcome: "failed",
      round: 1,
      missing: ["no pull request is open yet"],
    });

    env.repo.update(session.id, (s) => ({ ...s, pr: PR }));
    prRows.set(PR.number, prOf(session.id, { headSha: HEAD }));
    expect(
      await loop.finish(session.id, { outcome: "success", tests: "pnpm test passed" }),
    ).toBeNull();
    expect(cards(session.id).at(-1)?.data).toMatchObject({
      outcome: "passed",
      headSha: HEAD,
      round: 1,
    });
  });

  it("fails a finish on an empty diff and on a diff that misses the paths the issue names", async () => {
    const session = gateSession({ pr: PR, result: null });
    prRows.set(PR.number, prOf(session.id, { headSha: HEAD }));

    changedPaths = [];
    const empty = await loop.finish(session.id, { outcome: "success", tests: "pnpm test passed" });
    expect(empty).toContain("- no changes");

    changedPaths = ["src/other.ts"];
    const off = await loop.finish(session.id, { outcome: "success", tests: "pnpm test passed" });
    expect(off).toContain("the diff touches none of the paths the issue names: src/app.tsx");
  });

  it("escalates a finish to the inbox after three failed rounds and stops adding rounds", async () => {
    const session = gateSession({ pr: null, result: null });
    const texts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const text = await loop.finish(session.id, { outcome: "success", tests: "pnpm test passed" });
      expect(text).toContain("no pull request is open yet");
      texts.push(text ?? "");
    }
    expect(texts[2]).toContain("stopped after 3 failed rounds");
    expect(texts[3]).toBe(texts[2]);
    expect(cards(session.id).map((c) => c.data.outcome)).toEqual([
      "failed",
      "failed",
      "cap_reached",
    ]);
    const inbox = env.inbox
      .list()
      .filter((item) => item.title.startsWith("Done gate failed after 3 rounds"));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.pr).toBeNull();
  });

  it("does not gate a finish that reports the work blocked", async () => {
    const session = gateSession({ pr: null, result: null });
    expect(await loop.finish(session.id, { outcome: "blocked", tests: undefined })).toBeNull();
    expect(cards(session.id)).toEqual([]);
  });
});

/** Write a project's `.codeden/project.json` (the gate reads it from the project's own folder). */
function writeConfigTo(projectPath: string, value: unknown): void {
  mkdirSync(join(projectPath, ".codeden"), { recursive: true });
  writeFileSync(join(projectPath, ".codeden", "project.json"), JSON.stringify(value));
}
