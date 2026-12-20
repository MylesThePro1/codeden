import { describe, expect, it } from "vitest";
import { createProject, updateProject } from "../src/mcp/tools/orchestrator/projects";

// #695/#206: Unrestricted is chosen by a person behind a warning; the orchestrator never sets it.
describe("the orchestrator's project tools", () => {
  const update = (autonomy: string | null) =>
    updateProject.input.safeParse({ projectId: "p1", autonomy }).success;
  const create = (autonomy: string) =>
    createProject.input.safeParse({ path: "/work/repo", autonomy }).success;

  it("refuse the unrestricted level and take every other one", () => {
    expect(update("unrestricted")).toBe(false);
    expect(create("unrestricted")).toBe(false);
    for (const level of ["read_only", "supervised", "auto", "full"]) {
      expect(update(level), level).toBe(true);
      expect(create(level), level).toBe(true);
    }
    expect(update(null)).toBe(true);
  });
});
