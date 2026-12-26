import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentEventToNewEvent, PRE_TOOL_HOOK_NOTICE } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { RunnerPort } from "../src/services/runner-port";
import { HooksLoop } from "../src/services/sessions/hooks-loop";
import { wait } from "./support/checks-env";
import { createGithubEnv } from "./support/github-env";

describe("pre_tool hooks on a provider that can't enforce them", () => {
  it.each([
    [false, 1],
    [true, 0],
  ])("says so once (enforced: %s)", async (preToolHooks, expected) => {
    const env = createGithubEnv();
    mkdirSync(join(env.githubProject.path, ".codeden"), { recursive: true });
    writeFileSync(
      join(env.githubProject.path, ".codeden", "project.json"),
      JSON.stringify({ hooks: [{ event: "pre_tool", command: "guard" }] }),
    );
    const session = env.addSession({ status: "running" });
    const runner = {
      providers: () => [
        { id: session.provider, displayName: "Codex", capabilities: { preToolHooks } },
      ],
    } as unknown as RunnerPort;
    const loop = new HooksLoop({
      store: env.store,
      repo: env.repo,
      project: () => env.githubProject,
      runnerOf: () => runner,
    });
    loop.start();
    env.store.append(
      [
        { type: "thread.started" as const, thread: { id: "t" } },
        { type: "turn.started" as const, threadId: "t", turnId: "u1" },
        { type: "turn.started" as const, threadId: "t", turnId: "u2" },
      ].map((e) => agentEventToNewEvent(session.id, e)),
    );
    await wait(50);
    const current = env.repo.find(session.id)?.session;
    const notices = current
      ? env.repo
          .rootItems(current, ["notice"])
          .filter((i) => i.kind === "notice" && i.code === PRE_TOOL_HOOK_NOTICE)
      : [];
    expect(notices).toHaveLength(expected);
    loop.stop();
    await env.close();
  });
});
