import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderInfo, Session } from "@codeden/contracts";
import {
  CheckpointList,
  DiffResult,
  RewindPreviewResponse,
  RewindSessionResponse,
  SessionSnapshot,
  TERMINAL_CONTROL_PREFIX,
  TerminalServerMessage,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { rewindRefusal } from "../src/services/sessions/rewind";
import { type Harness, startHarness, TOKEN, waitUntil } from "./support/harness";

let h: Harness;
/** `CODEDEN_SHELL` as it was before this file pointed it at an absolute powershell.exe. */
let shellBefore: string | undefined;

beforeAll(async () => {
  // The terminal test's runner must find a shell by absolute path (a bare `powershell.exe`
  // depends on the runner child's PATH, which need not include System32 here).
  shellBefore = process.env.CODEDEN_SHELL;
  if (process.platform === "win32" && !shellBefore) {
    process.env.CODEDEN_SHELL = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
  }
  h = await startHarness();
});

afterAll(async () => {
  await h?.close();
  if (shellBefore === undefined) delete process.env.CODEDEN_SHELL;
  else process.env.CODEDEN_SHELL = shellBefore;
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
    const maxBefore = Math.max(...(await checkpointsOf(sessionId)).map((c) => c.index));
    const res = await rewind(sessionId, { turnId: turns[0], scope: "code" });
    expect(res.status).toBe(200);
    const body = RewindSessionResponse.parse(res.body);
    expect(body).toMatchObject({ turnId: turns[0], scope: "code", summarizeMode: "none" });
    expect(body.checkpointIndex).toBe(1);
    // The losses are enumerated end to end, untracked creations included.
    expect(body.deleted).toEqual(expect.arrayContaining(["a.txt", "b.txt"]));
    expect(body.restored).toEqual([]);

    // The files are as they were after the first turn; the conversation is untouched.
    expect(existsSync(join(worktree, "a.txt"))).toBe(false);
    expect(existsSync(join(worktree, "b.txt"))).toBe(false);
    // A safety checkpoint was taken just before restoring (restorable if a restore fails).
    const afterCps = await checkpointsOf(sessionId);
    expect(afterCps.some((c) => c.index > maxBefore && c.turnId === null)).toBe(true);
    expect((await h.detail(sessionId)).session.resumeToken).toBe(tokenBefore);
    const snap = await snapshotOf(sessionId);
    expect(userTexts(snap)).toEqual(expect.arrayContaining(["first", "second", "third"]));
    expect(rewoundNotices(snap)).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          scope: "code",
          turnId: turns[0],
          deleted: expect.arrayContaining(["a.txt", "b.txt"]),
        }),
      }),
    ]);

    // Rewinding the code to the latest turn restores that turn's own checkpoint (index 3),
    // bringing its files back — never a silently older snapshot.
    const resLatest = await rewind(sessionId, { turnId: turns[2], scope: "code" });
    expect(resLatest.status).toBe(200);
    const latestBody = RewindSessionResponse.parse(resLatest.body);
    expect(latestBody.checkpointIndex).toBe(3);
    // Restored files come back through git checkout (CRLF smudge on Windows): compare lines.
    expect(readFileSync(join(worktree, "a.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("two\n");
    expect(readFileSync(join(worktree, "b.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("b\n");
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
    expect(body2.deleted).toContain("late.txt");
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

  it("refuses a code rewind on uncovered changes and previews the losses", async () => {
    const sessionId = await h.startFakeSession("one");
    const worktree = (await h.detail(sessionId)).session.worktreePath ?? "";
    await waitUntil(async () => ((await checkpointsOf(sessionId)).length >= 2 ? true : undefined));
    writeFileSync(join(worktree, "span.txt"), "span\n");
    writeFileSync(join(worktree, "covered.txt"), "v1\n");
    await send(sessionId, "two");
    const turns = await turnIdsOf(sessionId);

    // Hand edits after the last turn: no checkpoint covers them.
    writeFileSync(join(worktree, "covered.txt"), "hand edit\n");
    writeFileSync(join(worktree, "manual.txt"), "mine\n");

    const preview = RewindPreviewResponse.parse(
      (await h.api("GET", `/sessions/${sessionId}/rewind-preview?turnId=${turns[0]}`)).body,
    );
    expect(preview.checkpointIndex).toBe(1);
    expect(preview.dirty).toEqual(expect.arrayContaining(["covered.txt", "manual.txt"]));
    expect(preview.losses).toEqual(
      expect.arrayContaining([
        { path: "span.txt", change: "delete" },
        { path: "covered.txt", change: "delete" },
      ]),
    );

    const refused = await rewind(sessionId, { turnId: turns[0], scope: "code" });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("dirty_tree");
    expect(JSON.stringify(refused.body)).toContain("covered.txt");
    expect(JSON.stringify(refused.body)).toContain("manual.txt");
    // Nothing was touched.
    expect(readFileSync(join(worktree, "covered.txt"), "utf8")).toBe("hand edit\n");
    expect(readFileSync(join(worktree, "manual.txt"), "utf8")).toBe("mine\n");

    // Discard the uncovered changes; the rewind then enumerates what it deletes.
    writeFileSync(join(worktree, "covered.txt"), "v1\n");
    rmSync(join(worktree, "manual.txt"));
    const res = await rewind(sessionId, { turnId: turns[0], scope: "code" });
    expect(res.status).toBe(200);
    const body = RewindSessionResponse.parse(res.body);
    expect(body.deleted).toEqual(expect.arrayContaining(["span.txt", "covered.txt"]));
    expect(existsSync(join(worktree, "span.txt"))).toBe(false);
    expect(existsSync(join(worktree, "covered.txt"))).toBe(false);
  });

  it("refuses a code rewind while another task uses the same checkout", async () => {
    const owner = await h.startFakeSession("owner one");
    const worktree = (await h.detail(owner)).session.worktreePath ?? "";
    await waitUntil(async () => ((await checkpointsOf(owner)).length >= 2 ? true : undefined));
    writeFileSync(join(worktree, "owned.txt"), "owned\n");
    await send(owner, "owner two");
    const turns = await turnIdsOf(owner);

    // A second session in the same checkout (an existing workspace on the owner's tree),
    // held waiting on a scripted approval so it stays active.
    const started = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      purpose: "sharer",
      workspace: { mode: "existing", path: worktree },
      input: { text: "[approval] hold" },
    });
    expect(started.status).toBe(200);
    const sharer = (started.body as { sessionId: string }).sessionId;
    await waitUntil(async () => {
      const d = await h.detail(sharer);
      return d.session.status === "waiting" ? true : undefined;
    });

    const refused = await rewind(owner, { turnId: turns[0], scope: "code" });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("workspace_busy");
    expect(readFileSync(join(worktree, "owned.txt"), "utf8")).toBe("owned\n");

    // Release the sharer (deny its approval), then the owner's rewind goes through.
    const snap = await snapshotOf(sharer);
    const request = snap.items.find(
      (r) => r.item.kind === "approval_request" && r.item.status === "in_progress",
    );
    expect(request?.item.kind).toBe("approval_request");
    const requestId = request?.item.kind === "approval_request" ? request.item.requestId : "";
    await h.api("POST", `/sessions/${sharer}/respond`, {
      requestId,
      response: { kind: "approval", decision: "deny" },
    });
    await waitUntil(async () =>
      (await h.detail(sharer)).session.status === "idle" ? true : undefined,
    );
    const res = await rewind(owner, { turnId: turns[0], scope: "code" });
    expect(res.status).toBe(200);
    expect(existsSync(join(worktree, "owned.txt"))).toBe(false);
  });

  it("refuses a code rewind while a terminal is open in the worktree", async () => {
    const sessionId = await h.startFakeSession("term one");
    const worktree = (await h.detail(sessionId)).session.worktreePath ?? "";
    await waitUntil(async () => ((await checkpointsOf(sessionId)).length >= 2 ? true : undefined));
    writeFileSync(join(worktree, "tfile.txt"), "t\n");
    await send(sessionId, "term two");
    const turns = await turnIdsOf(sessionId);

    const url = `${h.server.url.replace("http", "ws")}/ws/pty?sessionId=${sessionId}&cols=100&rows=20`;
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${TOKEN}` } });
    const frames: string[] = [];
    ws.on("message", (data) => {
      if (String(data).startsWith(TERMINAL_CONTROL_PREFIX)) {
        const frame = TerminalServerMessage.parse(
          JSON.parse(String(data).slice(TERMINAL_CONTROL_PREFIX.length)),
        );
        frames.push(frame.type);
      }
    });
    try {
      await waitUntil(() => (frames.includes("opened") ? true : undefined));
      const refused = await rewind(sessionId, { turnId: turns[0], scope: "code" });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain("workspace_busy");
      expect(readFileSync(join(worktree, "tfile.txt"), "utf8")).toBe("t\n");
      // Closing the socket only detaches; kill the terminal itself, then the rewind goes.
      ws.send(JSON.stringify({ type: "kill" }));
      await waitUntil(() => (frames.includes("exited") ? true : undefined));
    } finally {
      ws.close();
    }
    await waitUntil(async () =>
      (await rewind(sessionId, { turnId: turns[0], scope: "code" })).status === 200
        ? true
        : undefined,
    );
    expect(existsSync(join(worktree, "tfile.txt"))).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "rolls the tree back whole when a restore hits a locked file",
    async () => {
      const sessionId = await h.startFakeSession("lock one");
      const worktree = (await h.detail(sessionId)).session.worktreePath ?? "";
      await waitUntil(async () =>
        (await checkpointsOf(sessionId)).length >= 2 ? true : undefined,
      );
      const lockedPath = join(worktree, "locked.txt");
      writeFileSync(lockedPath, "v0\n");
      await send(sessionId, "lock two");
      writeFileSync(lockedPath, "v2\n");
      writeFileSync(join(worktree, "plain.txt"), "p\n");
      await send(sessionId, "lock three");
      const turns = await turnIdsOf(sessionId);
      const maxBefore = Math.max(...(await checkpointsOf(sessionId)).map((c) => c.index));

      // Hold locked.txt open with ReadWrite sharing (reads fine, delete/rename refused) —
      // the dev-server shape. The marker lives outside the worktree so it is not itself dirty.
      const marker = join(h.home, "lock-ready");
      const powershell = join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      const locker = spawn(
        powershell,
        [
          "-NoProfile",
          "-Command",
          "$f=[System.IO.File]::Open($env:LOCK_PATH,'Open','ReadWrite','ReadWrite');" +
            "[System.IO.File]::WriteAllText($env:LOCK_MARKER,'ok');" +
            "Start-Sleep -Seconds 600;$f.Close()",
        ],
        { stdio: "ignore", env: { ...process.env, LOCK_PATH: lockedPath, LOCK_MARKER: marker } },
      );
      locker.on("error", () => undefined);
      try {
        await waitUntil(() => (existsSync(marker) ? true : undefined), 180_000);
        const refused = await rewind(sessionId, { turnId: turns[1], scope: "code" });
        expect(refused.status).toBe(409);
        expect(JSON.stringify(refused.body)).toContain("restore_failed");
        // Fully unchanged: the locked file kept its newer content and the plain file stayed.
        expect(readFileSync(lockedPath, "utf8")).toBe("v2\n");
        expect(readFileSync(join(worktree, "plain.txt"), "utf8")).toBe("p\n");
        // The safety checkpoint taken just before the failed restore exists and is the
        // newest snapshot (turnId null).
        const cps = await checkpointsOf(sessionId);
        const safety = cps.filter((c) => c.index > maxBefore && c.turnId === null).at(-1);
        expect(safety).toBeTruthy();
        // The safety checkpoint is selectable: the Diff panel's checkpoint list offers it
        // by index, and restoring that index works (a no-op here — the tree already matches).
        const diff = DiffResult.parse(
          (await h.api("POST", `/sessions/${sessionId}/diff`, { kind: "session" })).body,
        );
        expect(diff.turns).toContainEqual(
          expect.objectContaining({
            id: `checkpoint-${safety?.index}`,
            label: `Checkpoint ${safety?.index}`,
          }),
        );
        const recovered = await h.api("POST", `/sessions/${sessionId}/restore`, {
          index: safety?.index,
        });
        expect(recovered.status).toBe(200);
      } finally {
        locker.kill();
      }
      // With the lock gone the same rewind succeeds.
      const res = await rewind(sessionId, { turnId: turns[1], scope: "code" });
      expect(res.status).toBe(200);
      expect(readFileSync(lockedPath, "utf8").replace(/\r\n/g, "\n")).toBe("v0\n");
      expect(existsSync(join(worktree, "plain.txt"))).toBe(false);
    },
  );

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
