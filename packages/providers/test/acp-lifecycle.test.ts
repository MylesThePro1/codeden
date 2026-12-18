import type { ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { chunk, completedOf, fakeAcp } from "./support/fake-acp";

describe("ACP session lifecycle", () => {
  const acp = fakeAcp();
  const { logged, open } = acp;

  it("resumes with session/resume (no replay) and forwards additional directories", async () => {
    const { session, reader } = await open([chunk("Hi."), { stopReason: "end_turn" }], {
      additionalDirectories: [acp.dir],
      env: { FAKE_ACP_LIFECYCLE: "1" },
    });
    await reader.turn("hello");
    expect(logged("session/new")[0]?.params).toMatchObject({
      additionalDirectories: [acp.dir],
    });

    await session.suspend?.();
    const events = await reader.turn("again");
    expect(events.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(logged("session/resume")).toHaveLength(1);
    expect(logged("session/resume")[0]?.params).toMatchObject({
      sessionId: "sess-1",
      additionalDirectories: [acp.dir],
    });
    expect(logged("session/load")).toEqual([]);
  }, 20_000);

  it("falls back to session/load when resume fails, dropping the replayed history", async () => {
    const { reader } = await open([chunk("Welcome back.")], {
      resumeToken: "sess-old",
      env: { FAKE_ACP_LIFECYCLE: "1", FAKE_ACP_RESUME: "fail" },
    });
    const events = await reader.turn("Continue");
    expect(logged("session/resume")).toHaveLength(1);
    expect(logged("session/load")).toHaveLength(1);
    const texts = (
      completedOf(reader.all, "assistant_message") as ItemOf<"assistant_message">[]
    ).map((m) => m.text);
    expect(texts).toEqual(["Welcome back."]);
    expect(events.some((e) => e.type === "turn.completed")).toBe(true);
  }, 20_000);

  it("does not send additional directories to an agent that doesn't support them", async () => {
    const { reader } = await open([chunk("Hi.")], { additionalDirectories: [acp.dir] });
    await reader.turn("hello");
    expect(logged("session/new")[0]?.params).not.toHaveProperty("additionalDirectories");
  });

  it("closes the agent's session when it supports session/close", async () => {
    const { session } = await open([chunk("Hi.")], { env: { FAKE_ACP_LIFECYCLE: "1" } });
    await session.close();
    expect(logged("session/close")).toHaveLength(1);
  });

  it("does not close the agent's session when it doesn't advertise it", async () => {
    const { session } = await open([chunk("Hi.")]);
    await session.close();
    expect(logged("session/close")).toEqual([]);
  });
});
