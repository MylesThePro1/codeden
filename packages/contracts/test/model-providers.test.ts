import { describe, expect, it } from "vitest";
import { TaskRoutingSettings } from "../src/model-providers";

describe("TaskRoutingSettings (#573)", () => {
  it("defaults to disabled, measured source, no rules", () => {
    const s = TaskRoutingSettings.parse({});
    expect(s).toEqual({ enabled: false, source: "measured", rules: [] });
  });

  it("keeps older settings files without taskRouting fields", () => {
    // Older shape: just enabled + rules (no source).
    const s = TaskRoutingSettings.parse({
      enabled: true,
      rules: [{ task: "debug", model: "codex/gpt-5.5" }],
    });
    expect(s.enabled).toBe(true);
    expect(s.source).toBe("measured");
    expect(s.rules[0]).toMatchObject({ task: "debug", model: "codex/gpt-5.5" });
  });

  it("accepts source rules or measured", () => {
    expect(TaskRoutingSettings.parse({ source: "rules" }).source).toBe("rules");
    expect(TaskRoutingSettings.parse({ source: "measured" }).source).toBe("measured");
    expect(() => TaskRoutingSettings.parse({ source: "other" })).toThrow();
  });

  it("accepts factory work type task kinds in rules", () => {
    const s = TaskRoutingSettings.parse({
      rules: [
        { task: "docs", model: "opencode/docs" },
        { task: "bug", model: "opencode/bug" },
        { task: "feature", model: "opencode/feat" },
      ],
    });
    expect(s.rules.map((r) => r.task)).toEqual(["docs", "bug", "feature"]);
  });
});
