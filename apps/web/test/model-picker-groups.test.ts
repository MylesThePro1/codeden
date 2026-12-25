import type { ModelInfo, ProviderInfo } from "@codeden/contracts";
import { expect, it } from "vitest";
import {
  detailText,
  freeProviders,
  groupRows,
} from "../src/components/composer/model-picker/groups";

const model = (id: string, over: Partial<ModelInfo> = {}) =>
  ({ id, label: id, efforts: [], free: true, ...over }) as ModelInfo;
const provider = (id: string, displayName: string, models: ModelInfo[]) =>
  ({ id, displayName, models }) as ProviderInfo;
const rowsOf = (p: ProviderInfo) =>
  p.models.map((m) => ({ key: `${p.id}::${m.id}`, provider: p, model: m }));

it("offers only free models, and keeps the one in use", () => {
  const pi = provider("pi", "Pi", [
    model("kilo/a"),
    model("kilo/paid", { free: false }),
    model("kilo/unknown", { free: undefined }),
    // Listed at no price, but not one of OpenRouter's free models.
    model("openrouter/auto"),
  ]);
  const claude = provider("claude", "Claude Code", [model("opus", { free: undefined })]);
  expect(freeProviders([pi, claude], null).map((p) => p.models.map((m) => m.id))).toEqual([
    ["kilo/a"],
  ]);
  const kept = freeProviders([pi, claude], { provider: "pi", model: "kilo/paid" });
  expect(kept[0]?.models.map((m) => m.id)).toEqual(["kilo/a", "kilo/paid"]);
  expect(freeProviders([claude], { provider: "claude", model: null })).toHaveLength(1);
});

it("puts models under the service that runs them, with the resting ones last", () => {
  const pi = provider("pi", "Pi", [
    model("opencode-go/iceman", { unavailable: { reason: "retired" } }),
    model("kilo/a"),
    model("nvidia/b"),
    model("kilo/c"),
  ]);
  expect(groupRows(rowsOf(pi)).map((g) => [g.title, g.rows.map((r) => r.model.id)])).toEqual([
    ["Kilo", ["kilo/a", "kilo/c"]],
    ["NVIDIA", ["nvidia/b"]],
    ["Not available right now", ["opencode-go/iceman"]],
  ]);
});

it("says each thing once", () => {
  const pi = provider("pi", "Pi", [
    model("kilo/a", { description: "kilo", contextWindow: 1_048_576 }),
    model("kilo/nvidia/nemotron-3.5:free", { label: "Nemotron 3.5 (Kilo, free)" }),
  ]);
  const [row, freeRow] = rowsOf(pi);
  expect(row && detailText(row, false)).toBe("1M context");
  expect(row && detailText(row, true)).toBe("Kilo · 1M context");
  expect(freeRow && detailText(freeRow, true)).toBe("Kilo · Free");
  expect(freeRow && groupRows([freeRow])[0]?.title).toBe("Kilo");
});
