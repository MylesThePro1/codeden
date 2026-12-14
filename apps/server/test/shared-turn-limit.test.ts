import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CreateProjectResponse,
  InboxItem,
  Settings,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

/**
 * The shared turn limit across all projects (#3, upstream 603): running turns hold a slot,
 * follow-ups and queued messages included, and a session that waits says why and where.
 */
describe("shared turn limit", () => {
  let h: Harness;
  let secondProject: string;

  beforeAll(async () => {
    h = await startHarness();
    const repo = join(h.home, "repo2");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(repo, "README.md"), "# second project\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    secondProject = CreateProjectResponse.parse(
      (await h.api("POST", "/projects", { source: { type: "local", path: repo } })).body,
    ).project.id;
  });

  afterAll(async () => {
    await h?.close();
  });

  it("offers a setting for the most turns at once, automatic by default", () => {
    expect(Settings.parse({}).sessions.maxActiveTurns).toBe("auto");
  });

  it("holds a second turn in another project while one runs, saying why and where", async () => {
    expect((await h.api("PATCH", "/settings", { sessions: { maxActiveTurns: 1 } })).status).toBe(
      200,
    );

    const startTurn = async (projectId: string) => {
      const res = await h.api("POST", "/sessions", {
        projectId,
        provider: "fake",
        purpose: `Shared limit ${Math.random()}`,
        // The approval keeps the turn running until it is answered.
        input: { text: "hold [approval]" },
      });
      const started = StartSessionResponse.parse(res.body);
      if (started.status !== "started") throw new Error(`not started: ${started.status}`);
      return started.sessionId;
    };

    const first = await startTurn(h.projectId);
    await waitUntil(async () =>
      (await h.detail(first)).session.status === "waiting" ? true : undefined,
    );

    const second = await startTurn(secondProject);
    // It must wait for the shared slot instead of starting its own turn (which would ask its
    // own approval). Today nothing limits it, so it runs too.
    const outcome = await waitUntil(async () => {
      const detail = await h.detail(second);
      return ["queued", "running", "waiting"].includes(detail.session.status)
        ? detail
        : undefined;
    });
    expect(outcome.session.status).toBe("queued");
    expect(outcome.session.workspace?.waiting?.reason).toMatch(/turn/i);
    expect(outcome.session.workspace?.waiting?.reason).toMatch(/\d/);

    // Answering the first turn ends it; the waiting turn then takes the slot and runs.
    const approval = ((await h.api("GET", `/inbox?sessionId=${first}`)).body as unknown[])
      .map((item) => InboxItem.parse(item))
      .find((item) => item.kind === "approval" && item.status === "open");
    if (!approval) throw new Error("the first turn asked no approval");
    await h.api("POST", `/inbox/${approval.id}/resolve`, {
      response: { kind: "approval", decision: "allow_once" },
    });
    await waitUntil(async () =>
      (await h.detail(second)).session.status === "waiting" ? true : undefined,
    );
  });
});
