import { defaultSettings } from "@codeden/contracts";
import { Box } from "@upstash/box";
import { afterEach, expect, it, vi } from "vitest";
import { RunnerLimits } from "../src/execution/limits";
import { boxLink, UpstashBackend } from "../src/execution/upstash";

afterEach(() => vi.restoreAllMocks());
it("bridges live binary frames and closes the link without a public endpoint", async () => {
  const bytes = Buffer.from([0, 255, 1, 8]);
  const write = vi.fn();
  let end!: (code: number) => void;
  const wait = new Promise<number>((resolve) => {
    end = resolve;
  });
  const session = vi.fn(async ({ onStdout }: { onStdout: (data: Uint8Array) => void }) => {
    onStdout(bytes);
    return { write, wait: () => wait, close: () => end(1) };
  });
  const link = boxLink(async () => ({ exec: { session } }) as unknown as Pick<Box, "exec">);
  const data: Buffer[] = [];
  link.stdout.on("data", (chunk) => data.push(chunk));
  await new Promise<void>((resolve) => link.stdin.write(bytes, () => resolve()));
  expect(write).toHaveBeenCalledWith(bytes);
  const closed = new Promise((resolve) => link.onExit(resolve));
  end(0);
  expect(await closed).toBe(0);
  expect(Buffer.concat(data)).toEqual(bytes);
});
it("does not remove an unowned Box or expose backend errors", async () => {
  const backend = new UpstashBackend("unused", "test-key");
  vi.spyOn(backend, "list").mockResolvedValue([]);
  const get = vi.spyOn(Box, "get");
  await expect(
    backend.remove({ container: "other", backend: "upstash-box", volume: "other" }),
  ).rejects.toThrow(/different installation/);
  expect(get).not.toHaveBeenCalled();
});
it("reserves capacity across concurrent requests", async () => {
  const limits = new RunnerLimits(() => ({ ...defaultSettings().worktrees, maxRunners: 1 }));
  let done!: () => void;
  const first = limits.admit(
    "upstash-box",
    [],
    true,
    () =>
      new Promise<void>((r) => {
        done = r;
      }),
  );
  const second = vi.fn();
  await expect(limits.admit("upstash-box", [], true, second)).rejects.toThrow(/Concurrent/);
  expect(second).not.toHaveBeenCalled();
  done();
  await first;
});
