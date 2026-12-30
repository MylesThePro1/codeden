import { describe, expect, it } from "vitest";
import {
  clearStartStep,
  START_STALL_MS,
  setStartStep,
  sweepStalledStarts,
} from "../src/services/sessions/start-progress";
import { createGithubEnv } from "./support/github-env";

describe("start progress", () => {
  it("shows the real step, and clears it once the start is over", async () => {
    const env = createGithubEnv();
    try {
      const session = env.addSession({ status: "starting" });
      setStartStep(env.repo, session.id, "setup", "pnpm install");
      expect(env.repo.get(session.id).workspace?.starting).toMatchObject({
        step: "setup",
        detail: "pnpm install",
      });
      clearStartStep(env.repo, session.id);
      expect(env.repo.get(session.id).workspace?.starting).toBeUndefined();
    } finally {
      await env.close();
    }
  });

  it("explains a start with no progress for 10 minutes and raises one retryable item", async () => {
    const env = createGithubEnv();
    try {
      const since = new Date(Date.now() - START_STALL_MS - 1_000).toISOString();
      const session = env.addSession({
        status: "starting",
        workspace: { starting: { step: "opening", since } },
      });
      const fresh = env.addSession({
        status: "starting",
        workspace: { starting: { step: "workspace", since: new Date().toISOString() } },
      });
      expect(sweepStalledStarts({ repo: env.repo, inbox: env.inbox })).toEqual([session.id]);
      const after = env.repo.get(session.id);
      expect(after.status).toBe("failed");
      expect(after.workspace?.starting).toMatchObject({ step: "opening", stalled: true });
      const items = env.inbox.list({ sessionId: session.id });
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: "run_failed", status: "open" });
      expect(items[0]?.body).toMatch(/no progress for 10 minutes/);
      expect(items[0]?.body).toMatch(/Retry/);
      // The start still making progress is left alone, and a second sweep adds nothing.
      expect(env.repo.get(fresh.id).status).toBe("starting");
      expect(sweepStalledStarts({ repo: env.repo, inbox: env.inbox })).toEqual([]);
      expect(env.inbox.list({ sessionId: session.id })).toHaveLength(1);
    } finally {
      await env.close();
    }
  });

  it("leaves a live start waiting for a slot alone, while real steps and stale waits still fail", async () => {
    const env = createGithubEnv();
    try {
      const old = new Date(Date.now() - START_STALL_MS - 1_000).toISOString();
      const waiting = env.addSession({
        status: "starting",
        workspace: { starting: { step: "waiting", detail: "2 starts ahead", since: old } },
      });
      const workspace = env.addSession({
        status: "starting",
        workspace: { starting: { step: "workspace", since: old } },
      });
      const live = new Set([waiting.id, workspace.id]);
      const cancelled: string[] = [];
      const result = sweepStalledStarts({
        repo: env.repo,
        inbox: env.inbox,
        live: (id) => live.has(id),
        cancel: (id) => {
          cancelled.push(id);
        },
      });
      // The live wait for a slot never counts: it is left queued, untouched. A real step old
      // for 10 minutes still fails and cancels its attempt.
      expect(result).toEqual([workspace.id]);
      expect(cancelled).toEqual([workspace.id]);
      const afterWaiting = env.repo.get(waiting.id);
      expect(afterWaiting.status).toBe("starting");
      expect(afterWaiting.workspace?.starting).toMatchObject({
        step: "waiting",
        detail: "2 starts ahead",
      });
      expect(afterWaiting.workspace?.starting?.stalled).toBeUndefined();
      expect(env.inbox.list({ sessionId: waiting.id })).toHaveLength(0);
      expect(env.repo.get(workspace.id).status).toBe("failed");

      // A waiting marker with no live attempt (left by a restart) still fails after 10 minutes.
      live.delete(waiting.id);
      expect(
        sweepStalledStarts({ repo: env.repo, inbox: env.inbox, live: (id) => live.has(id) }),
      ).toEqual([waiting.id]);
      const stale = env.repo.get(waiting.id);
      expect(stale.status).toBe("failed");
      expect(stale.workspace?.starting).toMatchObject({ step: "waiting", stalled: true });
      expect(env.inbox.list({ sessionId: waiting.id })).toHaveLength(1);
    } finally {
      await env.close();
    }
  });
});
