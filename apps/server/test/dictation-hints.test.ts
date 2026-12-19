import { describe, expect, it } from "vitest";
import {
  DICTATION_HINT_TEXT_MAX_CHARS,
  sessionTerms,
} from "../src/services/voice/hints/dictation-hints";

describe("sessionTerms", () => {
  it("reads the end of a long message, not its start", () => {
    const text = `OldestIdentifier ${"word ".repeat(200)} NewestIdentifier`;
    expect(text.length).toBeGreaterThan(DICTATION_HINT_TEXT_MAX_CHARS);

    const terms = sessionTerms([text]);

    expect(terms).toContain("NewestIdentifier");
    expect(terms).not.toContain("OldestIdentifier");
  });

  it("caps each message on its own", () => {
    const long = `BuriedIdentifier ${"word ".repeat(200)}`;
    expect(long.length).toBeGreaterThan(DICTATION_HINT_TEXT_MAX_CHARS);

    const terms = sessionTerms([long, "ShortMessageIdentifier"]);

    expect(terms).toContain("ShortMessageIdentifier");
    expect(terms).not.toContain("BuriedIdentifier");
  });
});
