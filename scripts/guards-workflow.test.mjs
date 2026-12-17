import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The guards run on pull requests and read the base branch from the checkout, so the workflow
// must never run in the pull request's own context with secrets (`pull_request_target`), must
// keep read-only permissions, and must keep the full history the classifier guard copies out.
const WORKFLOW = readFileSync(
  fileURLToPath(new URL("../.github/workflows/guards.yml", import.meta.url)),
  "utf8",
);

describe("guards workflow", () => {
  it("runs on pull requests, never pull_request_target", () => {
    expect(WORKFLOW).toMatch(/^on:\n(?:.*\n)*? {2}pull_request:/m);
    expect(WORKFLOW).not.toContain("pull_request_target");
  });

  it("keeps read-only permissions and uses no secrets", () => {
    expect(WORKFLOW).toContain("permissions:\n  contents: read");
    expect(WORKFLOW).not.toMatch(/secrets\./);
  });

  it("checks out the full history and runs both guards", () => {
    expect(WORKFLOW).toContain("fetch-depth: 0");
    expect(WORKFLOW).toContain("pnpm guard:classifier");
    expect(WORKFLOW).toContain("pnpm guard:docs");
  });
});
