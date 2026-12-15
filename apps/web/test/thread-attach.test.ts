import type {
  ItemRecord,
  Project,
  Session,
  SessionSnapshot,
  Snapshot,
  TranscriptSearchHit,
} from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { detectTrigger } from "@/components/composer/trigger";
import type { CodeDenClient } from "@/lib/api";
import { createMockClient } from "@/lib/api/mock";
import { MockWorld } from "@/lib/api/mock/world";
import { hitLinkSearch, promptHits } from "@/lib/search";
import { sendToSession } from "@/lib/send-to-session";
import {
  checkThreadAttachGate,
  estimateTokens,
  formatThreadAttachBlock,
  parseThreadAttachRefs,
  rankThreadCandidates,
  THREAD_ATTACH_MAX_CHARS,
  THREAD_ATTACH_MAX_TOKENS,
  threadAttachBlockFor,
  threadAttachRefusal,
  threadExcerpt,
} from "@/lib/thread-attach";

const at = "2026-11-07T10:00:00.000Z";

function record(position: number, item: ItemRecord["item"]): ItemRecord {
  return {
    sessionId: "s-big",
    threadId: "t-big",
    turnId: "u-big",
    position,
    item,
    createdAt: at,
    updatedAt: at,
  };
}

describe("@thread excerpt", () => {
  it("inserts a bounded excerpt with a link back to the source thread", () => {
    const world = new MockWorld();
    const snap = world.sessionSnapshot("s-webhooks");
    const block = threadAttachBlockFor(snap, snap.session);

    expect(block).toContain("failed payment webhooks are never retried");
    expect(block).toContain("Source: /sessions/s-webhooks");
    expect(block).not.toContain("[Truncated:");
    expect(parseThreadAttachRefs(block)).toEqual(["s-webhooks"]);
    const excerpt = threadExcerpt(snap);
    expect(excerpt.truncated).toBe(false);
    expect(excerpt.text.length).toBeLessThanOrEqual(THREAD_ATTACH_MAX_CHARS);
    expect(estimateTokens(excerpt.text)).toBeLessThanOrEqual(THREAD_ATTACH_MAX_TOKENS);
  });

  it("truncates an oversized thread with a notice and keeps the source link", () => {
    const world = new MockWorld();
    const base = world.sessionSnapshot("s-checkout");
    const snap: SessionSnapshot = {
      ...base,
      session: { ...base.session, id: "s-big", rootThreadId: "t-big" },
      items: [
        record(0, {
          id: "b-u1",
          kind: "user_message",
          status: "completed",
          input: { text: "Start the big thread", attachments: [] },
        }),
        record(1, {
          id: "b-a1",
          kind: "assistant_message",
          status: "completed",
          text: "word ".repeat(5000),
        }),
      ],
    };
    const excerpt = threadExcerpt(snap);
    expect(excerpt.truncated).toBe(true);
    expect(excerpt.text.length).toBeLessThanOrEqual(THREAD_ATTACH_MAX_CHARS);
    expect(estimateTokens(excerpt.text)).toBeLessThanOrEqual(THREAD_ATTACH_MAX_TOKENS);

    const block = formatThreadAttachBlock({
      sessionId: "s-big",
      title: "Big thread",
      excerpt,
    });
    expect(block).toContain("[Truncated:");
    expect(block).toContain("Source: /sessions/s-big");
    expect(parseThreadAttachRefs(block)).toEqual(["s-big"]);
  });
});

describe("@thread send-time gate (#45, target project/model)", () => {
  const blocked = {
    sourceProjectName: "Alpha",
    sourceProjectPrivate: true,
    crossProject: true,
    targetModelMayTrain: true,
    targetModelLabel: "Trainy",
  };

  it("refuses a private cross-project attach to a may-train model, with the reason", () => {
    const reason = threadAttachRefusal(blocked);
    expect(reason).toContain("Alpha");
    expect(reason).toContain("Trainy");
    expect(reason).toContain("may train");
  });

  it("allows same-project, public-source and no-train-model attaches", () => {
    expect(threadAttachRefusal({ ...blocked, crossProject: false })).toBeNull();
    expect(threadAttachRefusal({ ...blocked, sourceProjectPrivate: false })).toBeNull();
    expect(threadAttachRefusal({ ...blocked, targetModelMayTrain: false })).toBeNull();
  });

  const session = (id: string, projectId: string): Session =>
    ({
      id,
      projectId,
      role: "agent",
      provider: "fake",
      model: "m1",
      title: id,
      purpose: id,
    }) as Session;

  function gateClient() {
    const projects = [
      { id: "p-a", name: "Alpha", blockTrainingModels: true },
      { id: "p-b", name: "Beta", blockTrainingModels: true },
    ] as Project[];
    const snapshot = {
      projects,
      sessions: [session("s1", "p-a")],
      runner: {
        providers: [
          {
            id: "fake",
            displayName: "Fake",
            capabilities: {},
            models: [
              {
                id: "m1",
                label: "Trainy",
                efforts: [],
                dataPolicy: {
                  training: "may-train",
                  retention: "unknown",
                  source: null,
                  checkedAt: null,
                },
              },
              {
                id: "m2",
                label: "Safe",
                efforts: [],
                dataPolicy: {
                  training: "no-train",
                  retention: "unknown",
                  source: null,
                  checkedAt: null,
                },
              },
            ],
          },
        ],
      },
    } as unknown as Snapshot;
    return {
      getSnapshot: vi.fn(async () => snapshot),
      getSessions: vi.fn(async () => []),
    };
  }

  const block =
    "--- Attached thread: Alpha work (session s1) ---\nSource: /sessions/s1\nexcerpt\n--- End attached thread ---";

  it("consults the gate at send time and refuses with the reason", async () => {
    const client = gateClient();
    const target = session("s-target", "p-b");
    const reason = await checkThreadAttachGate(client, block, {
      projectId: "p-b",
      providerId: "fake",
      modelId: "m1",
    });
    expect(reason).toContain("Alpha");
    expect(reason).toContain("Trainy");

    const sendMessage = vi.fn(async () => {});
    const full = { ...client, sendMessage } as unknown as CodeDenClient;
    await expect(
      sendToSession(full, target, { text: block, attachments: [] }, "send"),
    ).rejects.toThrow(/Alpha/);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends when the target model does not may train", async () => {
    const client = gateClient();
    const sendMessage = vi.fn(async () => {});
    const full = { ...client, sendMessage } as unknown as CodeDenClient;
    const target = { ...session("s-target", "p-b"), model: "m2" } as Session;
    await sendToSession(full, target, { text: block, attachments: [] }, "send");
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it("reads no snapshot when the message carries no attach block", async () => {
    const client = gateClient();
    expect(
      await checkThreadAttachGate(client, "plain message", {
        projectId: "p-b",
        providerId: "fake",
        modelId: "m1",
      }),
    ).toBeNull();
    expect(client.getSnapshot).not.toHaveBeenCalled();
  });
});

describe("in-session prompt jump", () => {
  it("finds a prompt by text in the open session and links to its item", async () => {
    const client = createMockClient();
    const res = await client.searchTranscripts({
      q: "failed payment webhooks",
      sessionId: "s-webhooks",
    });
    const prompts = promptHits(res.hits);
    expect(prompts.map((h) => h.itemId)).toContain("wh-u1");
    const hit = prompts.find((h) => h.itemId === "wh-u1") as TranscriptSearchHit;
    expect(hitLinkSearch(hit)).toEqual({ item: "wh-u1" });
  });

  it("stays inside the open session", async () => {
    const client = createMockClient();
    const res = await client.searchTranscripts({
      q: "failed payment webhooks",
      sessionId: "s-deps",
    });
    expect(res.hits.some((h) => h.itemId === "wh-u1")).toBe(false);
    expect(res.hits.every((h) => h.sessionId === "s-deps")).toBe(true);
  });

  it("offers only prompts, not replies", () => {
    const hits = [
      { itemId: "a", kind: "assistant_message" },
      { itemId: "u", kind: "user_message" },
    ] as TranscriptSearchHit[];
    expect(promptHits(hits).map((h) => h.itemId)).toEqual(["u"]);
  });
});

describe("@thread trigger and candidates", () => {
  it("detects @thread with its query, apart from file mentions", () => {
    const text = "please @thread webhook retries";
    expect(detectTrigger(text, text.length)).toMatchObject({
      kind: "thread",
      query: "webhook retries",
      start: 7,
    });
    expect(detectTrigger("@thread ", "@thread ".length)).toMatchObject({
      kind: "thread",
      query: "",
      start: 0,
    });
    expect(detectTrigger("@src/cart", 9)).toMatchObject({ kind: "mention", query: "src/cart" });
    expect(detectTrigger("mail me@thread please", "mail me@thread please".length)).toBeNull();
  });

  it("ranks sessions by title and purpose, excluding the current session", () => {
    const sessions = [
      { id: "a", title: "Webhook retries", purpose: "Fix #88" },
      { id: "b", title: "Checkout flake", purpose: "webhooks in passing" },
      { id: "c", title: "Webhook retries (old)", purpose: "done" },
    ] as Session[];
    expect(rankThreadCandidates(sessions, "webhook retries").map((s) => s.id)).toEqual(["a", "c"]);
    expect(rankThreadCandidates(sessions, "", "a").map((s) => s.id)).toEqual(["b", "c"]);
  });
});
