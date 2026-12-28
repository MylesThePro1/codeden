import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { doneGateApplies } from "../src/services/sessions/done-gate";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;

const linked: Session = {
  ...sampleSession,
  projectId: "p1",
  issue: { number: 12, url: "https://github.com/acme/codeden/issues/12" },
};

function writeConfig(value: unknown): void {
  mkdirSync(join(dir, ".codeden"), { recursive: true });
  writeFileSync(
    join(dir, ".codeden", "project.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-done-gate-"));
});

afterEach(async () => {
  await removeTree(dir);
});

describe("doneGateApplies", () => {
  it("reads doneGate from the project's own .codeden/project.json", () => {
    writeConfig({ doneGate: false });
    expect(doneGateApplies(linked, dir)).toBe(false);
    writeConfig({ doneGate: true });
    expect(doneGateApplies(linked, dir)).toBe(true);
  });

  it("defaults on when the file, key or config is missing, and never gates without a path", () => {
    expect(doneGateApplies(linked, dir)).toBe(true);
    writeConfig({});
    expect(doneGateApplies(linked, dir)).toBe(true);
    writeConfig("{ broken");
    expect(doneGateApplies(linked, dir)).toBe(true);
    expect(doneGateApplies(linked, null)).toBe(false);
    expect(doneGateApplies(linked, undefined)).toBe(false);
  });

  it("never gates a session that is not eligible", () => {
    writeConfig({});
    expect(doneGateApplies({ ...linked, issue: null }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, role: "pm" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, role: "orchestrator" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, autonomy: "read_only" }, dir)).toBe(false);
    expect(doneGateApplies({ ...linked, startedBy: { kind: "pm", id: "factory" } }, dir)).toBe(
      false,
    );
  });
});
