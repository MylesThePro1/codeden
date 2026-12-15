import type { RunnerConnectionStatus, Snapshot, UiServerMessage } from "@codeden/contracts";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import type { CodeDenClient } from "@/lib/api/client";
import { createMockClient } from "@/lib/api/mock";
import { snapshotKey } from "@/lib/queries";
import { startRealtime } from "@/lib/realtime";
import { useConnectionStore } from "@/stores/connection";

let stop: (() => void) | undefined;
afterEach(() => stop?.());

/** A client with a real snapshot whose live messages the test sends. */
async function liveClient() {
  const snapshot = await createMockClient().getSnapshot();
  let push: (msg: UiServerMessage) => void = () => {};
  const client = {
    getSnapshot: async () => snapshot,
    subscribe: (_fromSeq: number, onMessage: (msg: UiServerMessage) => void) => {
      push = onMessage;
      return () => {};
    },
    onConnectionChange: () => () => {},
  } as unknown as CodeDenClient;
  return { snapshot, client, push: (msg: UiServerMessage) => push(msg) };
}

describe("realtime runner status", () => {
  it("applies a live runner update to the snapshot the pickers read", async () => {
    const { snapshot, client, push } = await liveClient();
    const queryClient = new QueryClient();
    stop = startRealtime(client, queryClient);
    await expect
      .poll(() => queryClient.getQueryData<Snapshot>(snapshotKey)?.seq)
      .toBe(snapshot.seq);

    const runner: RunnerConnectionStatus = {
      ...snapshot.runner,
      state: "connected",
      providers: [
        {
          id: "codex",
          displayName: "Codex",
          capabilities: snapshot.runner.providers[0]?.capabilities ?? ({} as never),
          models: [
            {
              id: "gpt-6.1-sol",
              label: "GPT-6.1-Sol",
              efforts: ["low", "medium", "high", "xhigh", "max"],
              isDefault: true,
              dataPolicy: {
                training: "unknown",
                retention: "unknown",
                source: null,
                checkedAt: null,
              },
            },
          ],
        },
      ],
    };
    push({ type: "runner", runner });

    const cached = queryClient.getQueryData<Snapshot>(snapshotKey);
    expect(cached?.runner.providers[0]?.models.map((m) => m.id)).toEqual(["gpt-6.1-sol"]);
    expect(cached?.sessions).toBe(snapshot.sessions);
    expect(useConnectionStore.getState().runner).toEqual(runner);
  });

  it("retries the snapshot reload after a resync instead of staying closed", async () => {
    const snapshot = await createMockClient().getSnapshot();
    let calls = 0;
    let subscribes = 0;
    let push: (msg: UiServerMessage) => void = () => {};
    const client = {
      getSnapshot: async () => {
        calls++;
        // The reload a resync asks for fails once (the server is mid-restart); the retry works.
        if (calls === 2) throw new Error("server restarting");
        return snapshot;
      },
      subscribe: (_fromSeq: number, onMessage: (msg: UiServerMessage) => void) => {
        subscribes++;
        push = onMessage;
        return () => {};
      },
      onConnectionChange: () => () => {},
    } as unknown as CodeDenClient;
    const queryClient = new QueryClient();
    stop = startRealtime(client, queryClient);
    await expect.poll(() => subscribes).toBe(1);

    push({ type: "resync", reason: "server_restarted", seq: snapshot.seq });

    // The failed reload is retried (after the usual pause) and resubscribes, rather than
    // leaving the store "closed" while the socket itself is fine.
    await expect.poll(() => subscribes, { timeout: 6_000, interval: 100 }).toBe(2);
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});
