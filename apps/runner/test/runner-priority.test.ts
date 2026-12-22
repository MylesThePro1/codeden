import { spawnSync } from "node:child_process";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { applyRunnerPriority } from "../src/util/priority";

describe("runner priority", () => {
  it("leaves the priority alone unless asked", () => {
    expect(applyRunnerPriority({})).toBeNull();
    expect(applyRunnerPriority({ CODEDEN_RUNNER_PRIORITY: "normal" })).toBeNull();
    expect(applyRunnerPriority({ CODEDEN_RUNNER_PRIORITY: "turbo" })).toMatch(/unknown/);
  });

  it("lowers a process, and what it starts inherits the priority", () => {
    const script = `
      const { applyRunnerPriority } = require(${JSON.stringify(require.resolve("../src/util/priority.ts"))});
      applyRunnerPriority({ CODEDEN_RUNNER_PRIORITY: "below_normal" });
      const child = require("child_process").spawnSync(process.execPath, ["-e", "console.log(require('os').getPriority())"], { encoding: "utf8" });
      console.log(require("os").getPriority(), child.stdout.trim());
    `;
    const run = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), "-e", script],
      {
        encoding: "utf8",
      },
    );
    const below = String(os.constants.priority.PRIORITY_BELOW_NORMAL);
    expect(run.stdout.trim().split(/\s+/)).toEqual([below, below]);
  });
});
