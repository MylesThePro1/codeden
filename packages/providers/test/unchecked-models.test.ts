import type { ModelInfo, ProviderStatus } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderAdapter } from "../src/adapter";
import { ModelCatalog } from "../src/models";
import { ProviderRegistry } from "../src/registry";

const model = (id: string): ModelInfo => ({ id, label: id, efforts: [] }) as unknown as ModelInfo;

const good: ProviderStatus = {
  providerId: "pi",
  installed: true,
  version: "1.0.0",
  executablePath: "/bin/pi",
  loggedIn: true,
  authMethod: "x",
  account: null,
  loginExpiresAt: null,
  supported: true,
  issues: [],
  checkedAt: "2026-01-01T00:00:00.000Z",
};

function adapterOf(overrides: Partial<ProviderAdapter>): ProviderAdapter {
  return { id: "pi", displayName: "Pi", ...overrides } as ProviderAdapter;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a provider check that could not finish", () => {
  it("keeps the last good model list, marked unchecked until the next good read", () => {
    const catalog = new ModelCatalog([model("default")]);
    const heard = vi.fn();
    catalog.subscribe(heard);
    expect(catalog.checked()).toBe(false);
    catalog.set([model("a")]);
    expect(catalog.checked()).toBe(true);
    catalog.checkFailed();
    expect(catalog.checked()).toBe(false);
    expect(catalog.list().map((m) => m.id)).toEqual(["a"]);
    // The same list confirmed again is news: sessions may be waiting for it.
    expect(catalog.set([model("a")])).toBe(true);
    expect(catalog.checked()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("keeps the last good detection and says it could not be confirmed", async () => {
    const issue = { code: "detect_failed" as const, message: "busy" };
    const detect = vi
      .fn<() => Promise<ProviderStatus>>()
      .mockResolvedValueOnce(good)
      .mockResolvedValueOnce({
        ...good,
        version: null,
        supported: false,
        loggedIn: null,
        issues: [issue],
      })
      .mockResolvedValueOnce({ ...good, installed: false, supported: false });
    const adapter = adapterOf({ detect });
    const registry = new ProviderRegistry([adapter]);
    await registry.detect(adapter);
    expect(await registry.detect(adapter)).toMatchObject({
      version: "1.0.0",
      supported: true,
      loggedIn: true,
      incomplete: true,
      issues: [issue],
    });
    // A finished check that finds it gone is believed.
    expect((await registry.detect(adapter)).installed).toBe(false);
  });

  it("asks again soon while a list is unchecked, and not once it is read", async () => {
    vi.useFakeTimers();
    let checked = false;
    const refreshModels = vi.fn(async () => {
      checked = refreshModels.mock.calls.length >= 2;
    });
    const registry = new ProviderRegistry([
      adapterOf({ modelsChecked: () => checked, refreshModels }),
    ]);
    const stop = registry.retryUncheckedModels([10, 20]);
    await vi.advanceTimersByTimeAsync(10);
    expect(refreshModels).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(refreshModels).toHaveBeenCalledTimes(2);
    stop();
  });
});
