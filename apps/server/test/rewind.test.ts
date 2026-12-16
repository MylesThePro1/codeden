import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderInfo, Session } from "@codeden/contracts";
import { CheckpointList, RewindSessionResponse, SessionSnapshot } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rewindRefusal } from "../src/services/sessions/rewind";
import { type Harness, startHarness, waitUntil } from "./support/harness";

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h?.close();
});

const checkpointsOf = async (sessionId: string) =>
  CheckpointList.parse((await h.api("GET", `/sessions/${sessionId}/checkpoints`)).body).checkpoints;

const snapshotOf = async (sessionId: string) =>
  SessionSnapshot.parse((await h.api("GET", `/sessions/${sessionId}/snapshot`)).body);

const rewind = async (sessionId: string, body: unknown) =>
  h.api("POST", `/sessions/${sessionId}/rewind`, body);

/** Send a message and wait for its turn (and checkpoint) to land. */
async function send(sessionId: string, text: string): Promise<void> {
  const before = (await checkpointsOf(sessionId)).length;
  expect((await h.api("POST", `/sessions/${sessionId}/messages`, { input: { text } })).status).toBe(
    200,
  );
  await waitUntil(async () => {
    const done = (await checkpointsOf(sessionId)).length > before;
    const idle = (await h.detail(sessionId)).session.status === "idle";
    return done && idle ? true : undefined;
  });
}

const turnIdsOf = async (sessionId: string) =>
  (await checkpointsOf(sessionId)).filter((c) => c.turnId !== null).map((c) => c.turnId as string);

const userTexts = (snap: SessionSnapshot) =>
  snap.items.flatMap((r) => (r.item.kind === "user_message" ? [r.item.input.text] : []));

const rewoundNotices = (snap: SessionSnapshot) =>
  snap.items.flatMap((r) =>
    r.item.kind === "notice" && r.item.code === "rewound" ? [r.item] : [],
  );

describe("in-place rewind (Fake provider)", () => {
  it("code-only reverts the files and keeps every message", async () => {
    const sessionId = await h.startFakeSession("first");
    const worktree = (await h.detail(sessionId)).session.worktreePath ?? "";
    expect(worktree).toBeTruthy();
    await waitUntil(async () => ((await checkpointsOf(sessionId)).length >= 2 ? true : undefined));

    writeFileSync(join(worktree, "a.txt"), "one\n");
    await send(sessionId, "second");
    writeFileSync(join(worktree, "a.txt"), "two\n");
    writeFileSync(join(worktree, "b.txt"), "b\n");
    await send(sessionId, "third");

    const turns = await turnIdsOf(sessionId);
    const tokenBefore = (await h.detail(sessionId)).session.resumeToken;
    const res = await rewind(sessionId, { turnId: turns[0], scope: "code" });
    expect(res.status).toBe(200);
    const body = RewindSessionResponse.parse(res.body);
    expect(body).toMatchObject({ turnId: turns[0], scope: "code", summarizeMode: "none" });
    expect(body.checkpointIndex).toBe(1);

    // The files are as they were after the first turn; the conversation is untouched.
    expect(existsSync(join(worktree, "a.txt"))).toBe(false);
    expect(existsSync(join(worktree, "b.txt"))).toBe(false);
    expect((await h.detail(sessionId)).session.resumeToken).toBe(tokenBefore);
    const snap = await snapshotOf(sessionId);
    expect(userTexts(snap)).toEqual(expect.arrayContaining(["first", "second", "third"]));
    expect(rewoundNotices(snap)).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ scope: "code", turnId: turns[0] }),
      }),
    ]);
  });

  it("conversation-only keeps the files and the next send resumes at the fork point", async () => {
    const sessionId = await h.startFakeSession("alpha");
    const worktree = (await h.detail(sessionId)).session.worktreePath ?? "";
    await waitUntil(async () => ((await checkpointsOf(sessionId)).length >= 2 ? true : undefined));

    writeFileSync(join(worktree, "keep.txt"), "keep\n");
    await send(sessionId, "beta");
    await send(sessionId, "gamma");

    const turns = await turnIdsOf(sessionId);
    const tokenBefore = (await h.detail(sessionId)).session.resumeToken;
    const res = await rewind(sessionId, { turnId: turns[0], scope: "conversation" });
    expect(res.status).toBe(200);
    const body = RewindSessionResponse.parse(res.body);
    expect(body.checkpointIndex).toBeNull();

    // Files kept, token swapped to the copy ending with the first turn, session not stopped.
    expect(readFileSync(join(worktree, "keep.txt"), "utf8")).toBe("keep\n");
    const after = await h.detail(sessionId);
    expect(after.session.resumeToken).not.toBe(tokenBefore);
    expect(after.session.resumeToken).toContain(`@${turns[0]}`);
    expect(after.session.status).toBe("idle");

    await send(sessionId, "delta");
    const resumed = await h.detail(sessionId);
    expect(resumed.session.resumeToken).toContain(`@${turns[0]}`);
    const snap = await snapshotOf(sessionId);
    expect(userTexts(snap)).toEqual(expect.arrayContaining(["alpha", "beta", "gamma", "delta"]));
    expect(rewoundNotices(snap).at(-1)?.data).toMatchObject({ scope: "conversation" });

    // Both, with a guided summary: files back to the second turn, conversation to its end,
    // and the Fake provider's focused compaction turn recording the focus.
    writeFileSync(join(worktree, "late.txt"), "late\n");
    await send(sessionId, "epsilon");
    const res2 = await rewind(sessionId, {
      turnId: turns[1],
      scope: "both",
      summarizeFocus: "keep beta",
    });
    expect(res2.status).toBe(200);
    const body2 = RewindSessionResponse.parse(res2.body);
    expect(body2.summarizeMode).toBe("focused");
    expect(body2.checkpointIndex).toBe(2);
    expect(existsSync(join(worktree, "late.txt"))).toBe(false);
    expect(readFileSync(join(worktree, "keep.txt"), "utf8")).toBe("keep\n");
    expect((await h.detail(sessionId)).session.resumeToken).toContain(`@${turns[1]}`);

    const compacted = await waitUntil(async () => {
      const s = await snapshotOf(sessionId);
      const turn = s.turns.find((t) => t.kind === "compact");
      return turn?.status === "completed" ? s : undefined;
    });
    const compactNotice = compacted.items.find(
      (r) => r.item.kind === "notice" && r.item.code === "context_compacted",
    );
    expect(compactNotice?.item).toMatchObject({ data: { focus: "keep beta" } });
    expect(rewoundNotices(compacted).at(-1)?.data).toMatchObject({
      scope: "both",
      summarizeMode: "focused",
      summarizeFocus: "keep beta",
    });
  });

  it("refuses a conversation rewind where the provider can't, with the reason", () => {
    const session: Session = {
      id: "s1",
      status: "idle",
      provider: "other",
      resumeToken: "tok-1",
      archivedAt: null,
    } as unknown as Session;
    const provider = (capabilities: object) =>
      ({ id: "other", displayName: "Other", capabilities }) as ProviderInfo;
    const busy = { delivering: false, queued: 0 };

    const unsupported = rewindRefusal(
      session,
      provider({ rewind: false }),
      { turnId: "u1", scope: "conversation" },
      busy,
    );
    expect(unsupported?.code).toBe("unsupported");
    expect(unsupported?.message).toMatch(/Other can't rewind a conversation/);
    // Code-only needs no provider support.
    expect(
      rewindRefusal(session, provider({ rewind: false }), { turnId: "u1", scope: "code" }, busy),
    ).toBeNull();
    // A guided summary on a provider that can't compact at all is refused, not dropped.
    const noCompact = rewindRefusal(
      session,
      provider({ rewind: true, compact: false }),
      { turnId: "u1", scope: "code", summarizeFocus: "keep auth" },
      busy,
    );
    expect(noCompact?.code).toBe("unsupported");
    expect(noCompact?.message).toMatch(/can't compact/);
    // While a turn runs or messages wait.
    expect(
      rewindRefusal(
        session,
        provider({ rewind: true }),
        { turnId: "u1", scope: "both" },
        {
          delivering: false,
          queued: 1,
        },
      )?.code,
    ).toBe("turn_running");
  });
});
