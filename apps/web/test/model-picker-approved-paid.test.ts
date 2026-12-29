import type { ModelInfo, ProviderInfo } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  detailText,
  freeProviders,
  groupRows,
} from "../src/components/composer/model-picker/groups";
import { modelAvailability } from "../src/components/composer/model-picker/logic";
import { factoryModelWarning } from "../src/components/factory/model-warning";

/** A model as the runner lists it, paid unless it says otherwise. */
const model = (id: string, over: Partial<ModelInfo> = {}) =>
  ({ id, label: id, efforts: [], free: false, ...over }) as ModelInfo;
const provider = (id: string, models: ModelInfo[]) =>
  ({ id, displayName: id, models }) as ProviderInfo;

const approved = "opencode-go/glm-5.3";
const approvedPaid = model(approved);
const unapprovedPaid = model("opencode-go/glm-5.2");
const opencode = provider("opencode", [approvedPaid, unapprovedPaid]);

describe("approved paid models in the picker and warnings (#639)", () => {
  it("treats an approved paid OpenCode Go model as ready and marks it paid", () => {
    expect(modelAvailability(approvedPaid, "opencode", [approved])).toMatchObject({
      ready: true,
      paid: true,
    });
  });

  it("keeps an unapproved paid model blocked", () => {
    expect(modelAvailability(unapprovedPaid, "opencode", [approved])).toMatchObject({
      ready: false,
    });
  });

  it("does not warn about an approved paid factory model, and warns about an unapproved one", () => {
    expect(factoryModelWarning(opencode, approved, [], [approved])).toBeNull();
    expect(factoryModelWarning(opencode, unapprovedPaid.id, [], [approved])).toContain(
      "can't run now",
    );
  });

  it("offers the approved paid model in the picker, marked Paid, and leaves the unapproved one out", () => {
    const offered = freeProviders([opencode], null, [approved]);
    const shown = offered[0]?.models ?? [];
    expect(shown.map((m) => m.id)).toEqual([approved]);
    const rows = shown.map((m) => ({
      key: `opencode::${m.id}`,
      provider: offered[0] as ProviderInfo,
      model: m,
    }));
    expect(groupRows(rows, [approved]).map((g) => g.title)).not.toContain(
      "Not available right now",
    );
    const row = rows[0];
    expect(row && detailText(row, false, [approved])).toContain("Paid");
  });
});
