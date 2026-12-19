import { describe, expect, it } from "vitest";
import {
  ApplyProjectTypeRequest,
  ProjectChecksResponse,
  ProjectType,
  ProjectTypeSuggestion,
} from "../src";

describe("project-type contracts (#103)", () => {
  it("round-trips a suggestion through its schema", () => {
    const suggestion = {
      type: "minecraft-paper",
      label: "Paper plugin",
      evidence: ["paper-plugin.yml", "build.gradle.kts"],
      snippet: '{\n  "checks": ["./gradlew test"]\n}\n',
      surveyDate: "2026-12-16",
    };
    expect(ProjectTypeSuggestion.parse(suggestion)).toEqual(suggestion);
    expect(ProjectType.options).toEqual(["minecraft-paper", "minecraft-mod", "launcher", "web"]);
  });

  it("defaults replaceChecks to false and suggestion to null", () => {
    expect(ApplyProjectTypeRequest.parse({ snippet: "{}" }).replaceChecks).toBe(false);
    expect(ProjectChecksResponse.parse({ checks: [] })).toEqual({
      checks: [],
      problems: [],
      suggestion: null,
    });
  });
});
