import { type InboxItem, InboxSettlement, inboxRestorable } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { triageItemId } from "../src/services/automations/triage";
import { resolveClosedDecisions, resolveClosedTriage } from "../src/services/github/triage-inbox";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P = "p-gh";
const ts = "2026-11-07T10:00:00.000Z";

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

/** An open inbox item of the GitHub project, as the services raise one. */
function item(id: string, patch: Partial<InboxItem> = {}): InboxItem {
  return env.inbox.put({
    id,
    kind: "triage",
    status: "open",
    priority: "normal",
    notify: "automation",
    title: `Item ${id}`,
    body: null,
    projectId: P,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: ts,
    updatedAt: ts,
    resolvedAt: null,
    resolution: null,
    ...patch,
  });
}

const url = (number: number) => `https://github.com/acme/widgets/issues/${number}`;
/** The open "Should I take this on?" decision for issue `number`, as triage raises it. */
const decision = (number: number) =>
  item(triageItemId(P, number), {
    title: `Should I take this on? #${number}`,
    issue: { number, url: url(number) },
  });
const status = (id: string) => env.inbox.find(id)?.status;
const find = (id: string): InboxItem => {
  const found = env.inbox.find(id);
  if (!found) throw new Error(`no inbox item ${id}`);
  return found;
};
const waitTick = () => new Promise((r) => setTimeout(r, 20));
const closed = (number: number, stateReason: "completed" | "not_planned" | null = null) => ({
  projectId: P,
  number,
  state: "closed" as const,
  stateReason,
});

/** Triage decisions follow their issue (#673): closing it resolves the decision, nothing else. */
describe("triage decisions of closed issues", () => {
  it("closes the decision when its issue closes, and leaves approvals and questions alone", async () => {
    env.gh.addIssue({ title: "Bug" });
    env.gh.addIssue({ title: "Other" });
    await env.service.syncNow(P);
    env.service.start({ sync: false });
    decision(1);
    decision(2);
    const approval = item("approval:s1", {
      kind: "approval",
      notify: "needs_you",
      priority: "high",
      issue: { number: 1, url: url(1) },
      sessionId: "s1",
      requestId: "r1",
    });
    const question = item("question:s1", {
      kind: "question",
      notify: "needs_you",
      issue: { number: 1, url: url(1) },
      sessionId: "s1",
    });

    env.gh.touch(1, (i) => {
      i.state = "closed";
      i.closedAt = env.gh.tick();
    });
    await env.service.syncNow(P);
    for (let i = 0; i < 50 && status(triageItemId(P, 1)) === "open"; i++) await waitTick();

    const settled = env.inbox.find(triageItemId(P, 1));
    expect(settled).toMatchObject({
      status: "resolved",
      resolution: { by: "codeden", note: "Issue #1 was closed" },
    });
    // The audit fields are the contracts' settlement, which round-trips.
    expect(InboxSettlement.parse(settled?.resolution)).toEqual({
      by: "codeden",
      note: "Issue #1 was closed",
    });
    expect(status(triageItemId(P, 2))).toBe("open");
    expect(status(approval.id)).toBe("open");
    expect(status(question.id)).toBe("open");

    // Reopened: the item stays in the history; the next triage run raises it again.
    env.gh.touch(1, (i) => {
      i.state = "open";
      i.closedAt = null;
    });
    await env.service.syncNow(P);
    await waitTick();
    expect(status(triageItemId(P, 1))).toBe("resolved");
  });

  it("records how the issue was closed and skips decisions already made", () => {
    decision(3);
    const declined = decision(4);
    env.inbox.close(declined, "dismissed", { decision: "decline" });
    const settled = resolveClosedTriage(env.inbox, [
      closed(3, "not_planned"),
      closed(4),
      closed(5),
    ]);
    expect(settled.map((i) => i.resolution)).toEqual([
      { by: "codeden", note: "Issue #3 was closed as not planned" },
    ]);
    expect(env.inbox.find(triageItemId(P, 4))?.resolution).toEqual({ decision: "decline" });
  });

  it("restores a PM resolution, never an automatic one", () => {
    const auto = decision(1);
    resolveClosedTriage(env.inbox, [closed(1)]);
    const pm = decision(2);
    env.inbox.settle(pm, { by: "pm", note: "Fixed by #99" });

    expect(inboxRestorable(find(auto.id))).toBe(false);
    expect(inboxRestorable(find(pm.id))).toBe(true);
    expect(env.inbox.restoreMany([auto.id, pm.id])).toEqual({ restored: 1, ids: [pm.id] });
    expect(env.inbox.find(pm.id)).toMatchObject({ status: "open", resolution: null });
    expect(env.inbox.find(auto.id)?.status).toBe("resolved");
  });

  it("resolves only factory decisions with the issue, not every message", () => {
    const decisionMessage = item("m-decision", {
      kind: "message",
      notify: "factory",
      issue: { number: 7, url: url(7) },
      decision: { question: "Proceed?", recommendation: "Yes", options: [] },
    });
    const notice = item("m-notice", {
      kind: "message",
      notify: "factory",
      issue: { number: 7, url: url(7) },
    });
    resolveClosedDecisions(env.inbox, [closed(7)]);
    expect(status(decisionMessage.id)).toBe("resolved");
    expect(status(notice.id)).toBe("open");
  });
});
