import { describe, expect, it } from "vitest";
import {
  sessionTranscriptMarkdown,
  type TranscriptSource,
} from "../src/services/sessions/transcript-markdown";
import { sampleSession } from "./helpers";

const title = "Use `a\\b` and \\[x\\] in <b>";
const text = "Use \\`a\\\\b\\` and \\\\\\[x\\\\\\] in &lt;b>";
const issue = { number: 7, title, url: "https://github.com/acme/app/issues/7" };
const pr = {
  number: 9,
  state: "open" as const,
  title,
  url: "https://github.com/acme/app/pull/9",
};

describe("transcript export link titles", () => {
  it("writes an issue's and a pull request's title as plain text inside their link", () => {
    const source: TranscriptSource = {
      session: { ...sampleSession, issue, pr },
      projectName: null,
      providerName: "Fake",
      forkedFromTitle: null,
      threads: [],
      turns: [],
      items: [],
      usage: null,
      exportedAt: new Date("2026-12-10T12:00:00.000Z"),
      version: "1.0.0",
    };
    const md = sessionTranscriptMarkdown(source);
    expect(md).toContain(`- **Issue:** [#7 ${text}](${issue.url})\n`);
    expect(md).toContain(`- **Pull request:** [#9 ${text}](${pr.url}) (open)\n`);
  });
});
