import type { ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { offersRunnableModel } from "../src/services/factory/sessions";

describe("offersRunnableModel", () => {
  const freebuff = (free: boolean) =>
    ({ id: "freebuff", models: [{ id: "freebuff", free }] }) as unknown as ProviderInfo;

  it("counts a free model that only runs when named", () => {
    expect(offersRunnableModel([freebuff(true)], "freebuff")).toBe(true);
    expect(offersRunnableModel([freebuff(false)], "freebuff")).toBe(false);
  });
});
