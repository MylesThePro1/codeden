import { FREECODE_SKILL_FILE, freecodeStartPrompt } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { DEFAULT_FREECODE_MODEL, freecodeModelInfos, startHint } from "../src/freecode/models";
import { FREECODE_SKILL } from "../src/freecode/skill";

describe("freecode start guidance", () => {
  it("sends the user the exact shared prompt, so what Settings copies is what the hint says", () => {
    expect(startHint("helium")).toContain(`"${freecodeStartPrompt("helium")}"`);
    expect(DEFAULT_FREECODE_MODEL).toBe("deepseek");
  });

  it("points at the skill the runner installs", () => {
    expect(FREECODE_SKILL_FILE).toBe(`~/.freecode/skills/${FREECODE_SKILL}/SKILL.md`);
  });

  it("marks every model nobody listens for with the hint that starts one", () => {
    const infos = freecodeModelInfos(new Map([["deepseek", 1]]));
    const waiting = infos.filter((m) => m.unavailable);
    expect(waiting.map((m) => m.id)).toEqual(["ember", "helium"]);
    for (const m of waiting) expect(m.unavailable?.reason).toBe(startHint(m.id));
    expect(infos.find((m) => m.id === "deepseek")?.parallelTurns).toBe(1);
  });
});
