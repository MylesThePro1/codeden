import { describe, expect, it } from "vitest";
import { FREECODE_DEFAULT_MODEL, FREECODE_SKILL_FILE, freecodeStartPrompt } from "../src";

describe("freecodeStartPrompt", () => {
  it("is the exact text the user sends to start a listening chat", () => {
    expect(freecodeStartPrompt("helium")).toBe(
      "Read the file ~/.freecode/skills/codeden-chat/SKILL.md and follow it: " +
        "listen to CodeDen as helium, and keep answering its messages until I stop you.",
    );
  });

  it("names the model it was given and nothing else", () => {
    for (const id of ["deepseek", "ember", "helium"]) {
      const prompt = freecodeStartPrompt(id);
      expect(prompt).toContain(`as ${id},`);
      expect(prompt).toContain(FREECODE_SKILL_FILE);
    }
  });

  it("defaults to the model the app runs when none is chosen", () => {
    expect(FREECODE_DEFAULT_MODEL).toBe("deepseek");
    expect(freecodeStartPrompt(FREECODE_DEFAULT_MODEL)).toContain(
      `listen to CodeDen as ${FREECODE_DEFAULT_MODEL},`,
    );
  });
});
