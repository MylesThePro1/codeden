import {
  type AgentEvent,
  agentEventToNewEvent,
  HELD_PATH_NOTICE,
  type Session,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PathClaims } from "../src/services/path-claims";
import { HeldPathGuard, heldPathNoticeId } from "../src/services/sessions/held-path-guard";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const PROJECT = "p-hold";
const T = "t-root";

let env: GithubEnv;
let claims: PathClaims;
let guard: HeldPathGuard;
let logs: string[];

beforeEach(() => {
  env = createGithubEnv();
  claims = new PathClaims(env.store);
  logs = [];
  guard = new HeldPathGuard({
    store: env.store,
    repo: env.repo,
    pathClaims: claims,
    log: (m) => logs.push(m),
  });
  guard.start();
});

afterEach(async () => {
  guard.stop();
  await env.close();
});

const append = (sessionId: string, ...events: AgentEvent[]) =>
  env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));

const edit = (id: string, turnId: string, n: number, path: string) =>
  append(id, {
    type: "item.completed",
    threadId: T,
    turnId,
    item: {
      id: `e${n}`,
      kind: "tool_call",
      status: "completed",
      toolName: "Edit",
      toolKind: "file_edit",
      changes: [{ path, change: "modify" }],
    },
  });

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

const notices = (sessionId: string) =>
  env.events.flatMap((e) => {
    if (e.sessionId !== sessionId || e.type !== "agent.item.completed") return [];
    const item = (e.payload as { item?: { kind?: string; code?: string; message?: string } }).item;
    return item?.kind === "notice" && item.code === HELD_PATH_NOTICE ? [item] : [];
  });

const newSession = (patch: Partial<Session> = {}) => {
  const s = env.addSession({ projectId: PROJECT, rootThreadId: T, status: "running", ...patch });
  append(s.id, { type: "thread.started", thread: { id: T } });
  return s;
};

describe("held-path guard", () => {
  it("cards one notice per held path per session, naming the other session", async () => {
    const holder = newSession({ status: "idle", title: "Auth work" });
    const editor = newSession({ title: "Auth follow-up" });
    claims.claimSessionPaths(PROJECT, holder.id, ["src/auth.ts", "src/users.ts"]);
    claims.claimSessionPaths(PROJECT, editor.id, ["src/own.ts"]);

    edit(editor.id, "u1", 1, "src/auth.ts");
    edit(editor.id, "u1", 2, "src/auth.ts");
    edit(editor.id, "u1", 3, "src/users.ts");
    edit(editor.id, "u1", 4, "src/own.ts");
    await wait(30);

    expect(notices(editor.id)).toHaveLength(2);
    const auth = env.repo.item(editor.id, heldPathNoticeId("u1", "src/auth.ts"))?.item as
      | { level?: string; message?: string; data?: { holderSessionId?: string } }
      | undefined;
    expect(auth).toMatchObject({
      level: "warning",
      data: { path: "src/auth.ts", holderSessionId: holder.id },
    });
    expect(auth?.message).toContain("src/auth.ts");
    expect(auth?.message).toContain("Auth work");
    expect(auth?.message).toContain(holder.id);
    // The editor's own claim is not another session's.
    expect(env.repo.item(editor.id, heldPathNoticeId("u1", "src/own.ts"))).toBeUndefined();
    expect(logs).toEqual([]);
  });

  it("emits no notice once the holder has finished", async () => {
    const stopped = newSession({ status: "idle", title: "Old holder" });
    const completed = newSession({ status: "idle", title: "Done holder" });
    const editor = newSession();
    claims.claimSessionPaths(PROJECT, stopped.id, ["src/stopped.ts"]);
    claims.claimSessionPaths(PROJECT, completed.id, ["src/completed.ts"]);
    env.repo.update(stopped.id, (s) => ({ ...s, status: "stopped" }));
    claims.releaseSession(stopped.id, "session_stopped");
    // A finished holder whose claim has not been cleaned up yet still counts as finished.
    env.repo.update(completed.id, (s) => ({ ...s, status: "completed" }));

    edit(editor.id, "u1", 1, "src/stopped.ts");
    edit(editor.id, "u1", 2, "src/completed.ts");
    await wait(30);

    expect(notices(editor.id)).toEqual([]);
  });
});
