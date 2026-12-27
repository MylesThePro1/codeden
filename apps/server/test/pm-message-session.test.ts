import { describe, expect, it, vi } from "vitest";
import { messageSession } from "../src/mcp/tools/pm/sessions";

function setup(opts: { status?: string; sent?: string; sendNow?: () => Promise<unknown> } = {}) {
  const session = { id: "s1", projectId: "p1", role: "agent", status: opts.status ?? "running" };
  const messages = [{ id: "old" }, { id: "new" }];
  const send = vi.fn(async () => ({ status: opts.sent ?? "queued" }));
  const sendNow = vi.fn(opts.sendNow ?? (async () => ({ status: "interrupted" })));
  const services = {
    sessionRepo: { find: () => ({ session }), get: () => session },
    sessions: { send },
    queue: { list: () => ({ messages }), sendNow },
  };
  const call = (whenBusy?: "now" | "queue" | "steer") =>
    messageSession.handler(
      { sessionId: "s1", text: "Fix the title", whenBusy } as never,
      { services, projectId: "p1" } as never,
    );
  return { call, send, sendNow, messages };
}

describe("message_session", () => {
  it("interrupts a busy agent by default, with the message it just sent", async () => {
    const t = setup();
    expect(await t.call()).toBe("Message interrupted.");
    expect(t.sendNow).toHaveBeenCalledWith("s1", "new");
  });

  it("queues only when asked to, and steers only when asked to", async () => {
    const t = setup();
    expect(await t.call("queue")).toBe("Message queued.");
    await t.call("steer");
    expect(t.send).toHaveBeenLastCalledWith(
      "s1",
      expect.objectContaining({ whenBusy: "steer" }),
      "pm",
    );
    expect(t.sendNow).not.toHaveBeenCalled();
  });

  it("leaves a session alone that took the message or is still waiting to start", async () => {
    const sent = setup({ sent: "sent" });
    expect(await sent.call()).toBe("Message sent.");
    const starting = setup({ status: "queued" });
    expect(await starting.call()).toBe("Message queued.");
    expect(sent.sendNow).not.toHaveBeenCalled();
    expect(starting.sendNow).not.toHaveBeenCalled();
  });

  it("says the message was sent when it was delivered in between, and queued when it was put back", async () => {
    const gone = setup({
      sendNow: async () => {
        gone.messages.pop();
        throw new Error("already sent");
      },
    });
    expect(await gone.call()).toBe("Message sent.");
    const back = setup({ sendNow: async () => Promise.reject(new Error("runner gone")) });
    expect(await back.call()).toBe("Message queued (runner gone).");
  });
});
