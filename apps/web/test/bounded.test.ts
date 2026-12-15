import { describe, expect, it } from "vitest";
import { bounded } from "@/lib/bounded";

describe("bounded loads (#27)", () => {
  it("passes a quick answer through", async () => {
    await expect(bounded(Promise.resolve(7), "Loading")).resolves.toBe(7);
  });

  it("keeps the original error", async () => {
    const boom = new Error("boom");
    await expect(bounded(Promise.reject(boom), "Loading")).rejects.toBe(boom);
  });

  it("fails a request that never answers, saying what was loading", async () => {
    await expect(bounded(new Promise(() => {}), "Loading the transcript", 25)).rejects.toThrow(
      /Loading the transcript took longer than .*Retry/,
    );
  });
});
