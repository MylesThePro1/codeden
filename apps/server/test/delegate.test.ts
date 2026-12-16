import {
  type InboxItem,
  InboxItem as InboxItemSchema,
  type ItemRecord,
  ThreadItemsPage,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

let h: Harness;

const call = (name: string, args: unknown, sessionId: string) =>
  h.server.services.tools.call(name, args, {
    role: "agent",
    sessionId,
    projectId: h.projectId,
    caller: "mcp",
    signal: new AbortController().signal,
  });

/** Call `delegate_task` as `parentId` and parse its JSON result. */
async function delegate(parentId: string, args: Record<string, unknown>) {
  const res = await call("delegate_task", args, parentId);
  expect(res.isError, res.text).toBe(false);
  return JSON.parse(res.text) as {
    status: string;
    childSessionId: string;
    group: string;
    provider: string;
    model: string | null;
    autonomy: string;
    worktree: string;
  };
}

const items = async (sessionId: string): Promise<ItemRecord[]> => {
  const d = await h.detail(sessionId);
  if (!d.session.rootThreadId) return [];
  const res = await h.api(
    "GET",
    `/sessions/${sessionId}/threads/${d.session.rootThreadId}/items?limit=500`,
  );
  return ThreadItemsPage.parse(res.body).items;
};

const userTexts = async (sessionId: string): Promise<string[]> =>
  (await items(sessionId)).flatMap((r) =>
    r.item.kind === "user_message" ? [r.item.input.text] : [],
  );

const resultMessages = async (parentId: string): Promise<string[]> =>
  (await userTexts(parentId)).filter((t) => t.startsWith("Delegate result"));

/** Wait until the parent's grouped delegate message arrived (and, by default, its echo turn settled). */
async function waitForResult(parentId: string, settled = true): Promise<string[]> {
  return waitUntil(
    async () => {
      const texts = await resultMessages(parentId);
      if (!settled) return texts.length > 0 ? texts : undefined;
      const d = await h.detail(parentId);
      return texts.length > 0 && d.session.status === "idle" ? texts : undefined;
    },
    // Two queued turns (child, then parent) on a busy box take longer than the 60 s default.
    180_000,
  );
}

const inboxOf = async (sessionId: string): Promise<InboxItem[]> =>
  ((await h.api("GET", `/inbox?sessionId=${sessionId}`)).body as unknown[]).map((i) =>
    InboxItemSchema.parse(i),
  );

async function startParent(autonomy?: string): Promise<string> {
  if (!autonomy) return h.startFakeSession("parent work");
  const res = await h.api("POST", "/sessions", {
    projectId: h.projectId,
    provider: "fake",
    autonomy,
    purpose: "delegate parent",
    input: { text: "parent work" },
  });
  const body = res.body as { sessionId: string };
  await waitUntil(async () =>
    (await h.detail(body.sessionId)).session.status === "idle" ? true : undefined,
  );
  return body.sessionId;
}

beforeAll(async () => {
  h = await startHarness({
    enableFakeAltProvider: true,
    // Short stall thresholds so the signal is testable without real 450 s waits (#88). 5 s,
    // not milliseconds: a launching/running child's normal event gaps are not stalls.
    delegate: { stallWarnMs: 5_000, stallCriticalMs: 60_000, sweepMs: 100, groupWindowMs: 50 },
  });
});
afterAll(async () => {
  await h?.close();
});

describe("delegate_task (#88)", () => {
  it("delegates cross-provider and returns exactly one grouped message per group", async () => {
    const parent = await startParent("full");
    const a = await delegate(parent, {
      goal: "Explore the auth module and propose a plan",
      provider: "fake-alt",
      model: "fake-alt-1",
      preset: "architect",
      group: "sweep",
      groupSize: 2,
    });
    const b = await delegate(parent, {
      goal: "Review the auth module",
      provider: "fake-alt",
      preset: "review",
      group: "sweep",
      groupSize: 2,
    });
    // Cross-provider child, linked to the parent, permissions capped by the preset.
    const childA = await h.detail(a.childSessionId);
    expect(childA.session.provider).toBe("fake-alt");
    expect(childA.session.parentSessionId).toBe(parent);
    expect(childA.session.startedBy).toMatchObject({ kind: "agent", id: parent });
    expect(childA.session.autonomy).toBe("read_only");
    expect(b.autonomy).toBe("read_only");

    const messages = await waitForResult(parent);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(a.childSessionId);
    expect(messages[0]).toContain(b.childSessionId);
    expect(messages[0]).toContain("Explore the auth module");
    expect(messages[0]).toContain("Review the auth module");

    // Still exactly one after things settle (no per-child second message).
    await new Promise((r) => setTimeout(r, 300));
    expect(await resultMessages(parent)).toHaveLength(1);
  });

  it("surfaces a child approval to the parent and keeps the actionable item in the inbox", async () => {
    const parent = await startParent();
    // The [approval] marker rides in context (only the child reads it): quoting the goal in
    // parent-facing messages must not make the parent's own turn ask for approval.
    const started = await delegate(parent, {
      goal: "Run the check",
      context: "[approval]",
      provider: "fake-alt",
    });
    const child = started.childSessionId;
    await waitUntil(async () =>
      (await h.detail(child)).session.status === "waiting" ? true : undefined,
    );
    const [approval] = (await inboxOf(child)).filter(
      (i) => i.kind === "approval" && i.status === "open",
    );
    expect(approval).toBeTruthy();
    expect((await h.detail(child)).session.parentSessionId).toBe(parent);

    // The parent is told once, naming the actionable inbox item; it cannot approve it itself.
    await waitUntil(async () => {
      const texts = await userTexts(parent);
      return texts.some((t) => t.includes((approval as InboxItem).id)) ? true : undefined;
    });

    const resolved = await h.api("POST", `/inbox/${(approval as InboxItem).id}/resolve`, {
      response: { kind: "approval", decision: "allow_once" },
    });
    expect(resolved.status).toBe(200);
    const messages = await waitForResult(parent, false);
    expect(messages.some((t) => t.includes(child))).toBe(true);
    // Five sequential turns (parent, child, parent, child, parent): on a busy box that
    // outgrows the runner project's 120 s; unloaded it is seconds.
  }, 300_000);

  it("refuses a may-train child in a blocking project, and allows it when the block is off", async () => {
    const parent = await startParent();
    const refused = await call(
      "delegate_task",
      { goal: "Summarise the repo", provider: "fake-alt", model: "fake-alt-train" },
      parent,
    );
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/may train/i);
    expect(h.server.services.delegate.childrenOf(parent)).toHaveLength(0);

    // The project's existing data-use toggle (#10; #81's semantics while it is open).
    await h.api("PATCH", `/projects/${h.projectId}`, { blockTrainingModels: false });
    try {
      const started = await delegate(parent, {
        goal: "Summarise the repo",
        provider: "fake-alt",
        model: "fake-alt-train",
      });
      expect(started.model).toBe("fake-alt-train");
      const messages = await waitForResult(parent);
      expect(messages.some((t) => t.includes(started.childSessionId))).toBe(true);
    } finally {
      await h.api("PATCH", `/projects/${h.projectId}`, { blockTrainingModels: true });
    }
  });

  it("keeps a schema-invalid result flagged after exactly one correction turn", async () => {
    const parent = await startParent();
    const started = await delegate(parent, {
      goal: "Return the verdict as JSON",
      provider: "fake-alt",
      outputSchema: {
        type: "object",
        required: ["ok"],
        properties: { ok: { type: "boolean" } },
      },
    });
    const messages = await waitForResult(parent);
    const grouped = messages.find((t) => t.includes(started.childSessionId));
    expect(grouped).toBeTruthy();
    // Raw text kept, flagged invalid — never dropped.
    expect(grouped).toContain("schema_valid: false");
    expect(grouped).toContain("Echo:");

    const record = h.server.services.delegate
      .childrenOf(parent)
      .find((c) => c.session.id === started.childSessionId)?.record;
    expect(record?.corrections).toBe(1);
    expect(record?.schemaValid).toBe(false);
    expect(record?.state).toBe("delivered");

    const childTexts = await userTexts(started.childSessionId);
    expect(
      childTexts.filter((t) => t.includes("did not match the required output schema")),
    ).toHaveLength(1);
  });

  it("caps delegate children per parent at 3", async () => {
    const parent = await startParent();
    const children: string[] = [];
    for (let i = 0; i < 3; i++) {
      const started = await delegate(parent, {
        goal: `Wait for approval ${i}`,
        context: "[approval]",
        provider: "fake-alt",
      });
      children.push(started.childSessionId);
    }
    await waitUntil(async () => {
      const statuses = await Promise.all(
        children.map(async (id) => (await h.detail(id)).session.status),
      );
      return statuses.every((s) => s === "waiting") ? true : undefined;
    });
    const fourth = await call("delegate_task", { goal: "One more", provider: "fake-alt" }, parent);
    expect(fourth.isError).toBe(true);
    expect(fourth.text).toMatch(/cap 3/);
    for (const id of children) await h.api("POST", `/sessions/${id}/stop`);
  });

  it("signals a quiet delegate child to its parent once", async () => {
    const parent = await startParent();
    const started = await delegate(parent, {
      goal: "Run the check quietly",
      context: "[approval]",
      provider: "fake-alt",
    });
    await waitUntil(async () =>
      (await h.detail(started.childSessionId)).session.status === "waiting" ? true : undefined,
    );
    await waitUntil(
      async () => {
        const texts = await userTexts(parent);
        return texts.some((t) => t.includes("has been quiet") && t.includes(started.childSessionId))
          ? true
          : undefined;
      },
      // The stall message queues behind the parent's approval-notice turn: two turns.
      180_000,
    );
    await new Promise((r) => setTimeout(r, 400));
    const stalls = (await userTexts(parent)).filter(
      (t) => t.includes("has been quiet") && t.includes(started.childSessionId),
    );
    expect(stalls).toHaveLength(1);
    await h.api("POST", `/sessions/${started.childSessionId}/stop`);
    // Sequential parent/child turns again: headroom for a busy box (see the approval test).
  }, 300_000);

  it("flushes an under-filled group as partial instead of stranding it", async () => {
    const parent = await startParent();
    const a = await delegate(parent, {
      goal: "First under-filled check",
      provider: "fake-alt",
      group: "under",
      groupSize: 3,
    });
    const b = await delegate(parent, {
      goal: "Second under-filled check",
      provider: "fake-alt",
      group: "under",
      groupSize: 3,
    });
    // The declared third child never spawns: the two that reported must still arrive,
    // flagged partial, rather than waiting forever for a member that will not come.
    const messages = await waitForResult(parent, false);
    const partial = messages.find((t) => t.includes("partial"));
    expect(partial).toBeTruthy();
    expect(partial).toContain("2 of 3");
    expect(partial).toContain(a.childSessionId);
    expect(partial).toContain(b.childSessionId);
  }, 300_000);

  it("flushes the reported members when a mid-group spawn is refused", async () => {
    const parent = await startParent();
    const a = await delegate(parent, {
      goal: "First refused-group check",
      provider: "fake-alt",
      group: "refused",
      groupSize: 3,
    });
    const b = await delegate(parent, {
      goal: "Second refused-group check",
      provider: "fake-alt",
      group: "refused",
      groupSize: 3,
    });
    const refused = await call(
      "delegate_task",
      {
        goal: "Third member may not train",
        provider: "fake-alt",
        model: "fake-alt-train",
        group: "refused",
        groupSize: 3,
      },
      parent,
    );
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/may train/i);
    const messages = await waitForResult(parent, false);
    const partial = messages.find((t) => t.includes("partial"));
    expect(partial).toBeTruthy();
    expect(partial).toContain("2 of 3");
    expect(partial).toContain(a.childSessionId);
    expect(partial).toContain(b.childSessionId);
  }, 300_000);

  it("delivers an over-filled group's extra member as a partial remainder", async () => {
    const parent = await startParent();
    const a = await delegate(parent, {
      goal: "First over-filled check",
      provider: "fake-alt",
      group: "over",
      groupSize: 2,
    });
    const b = await delegate(parent, {
      goal: "Second over-filled check",
      provider: "fake-alt",
      group: "over",
      groupSize: 2,
    });
    // A third member past the declared size, held on an approval so the first two
    // deliver as the declared full batch before it reports.
    const c = await delegate(parent, {
      goal: "Extra over-filled check",
      context: "[approval]",
      provider: "fake-alt",
      group: "over",
      groupSize: 2,
    });
    const first = await waitForResult(parent, false);
    const full = first.find((t) => t.includes(a.childSessionId));
    expect(full).toBeTruthy();
    expect(full).toContain(b.childSessionId);
    expect(full).not.toContain(c.childSessionId);

    await waitUntil(async () =>
      (await h.detail(c.childSessionId)).session.status === "waiting" ? true : undefined,
    );
    const [approval] = (await inboxOf(c.childSessionId)).filter(
      (i) => i.kind === "approval" && i.status === "open",
    );
    expect(approval).toBeTruthy();
    const resolved = await h.api("POST", `/inbox/${(approval as InboxItem).id}/resolve`, {
      response: { kind: "approval", decision: "allow_once" },
    });
    expect(resolved.status).toBe(200);

    const partial = await waitUntil(async () => {
      const messages = await resultMessages(parent);
      return messages.find((t) => t.includes(c.childSessionId) && t.includes("partial"));
    }, 180_000);
    expect(partial).toContain("1 of 2");
    // The full batch was delivered exactly once, before the remainder.
    const all = await resultMessages(parent);
    expect(all.filter((t) => t.includes(a.childSessionId))).toHaveLength(1);
  }, 300_000);
});
