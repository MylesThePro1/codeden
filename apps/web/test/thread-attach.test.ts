import { describe, expect, it } from "vitest";
import {
  boundedExcerpt,
  threadAttachAllowed,
  threadAttachBlock,
  THREAD_EXCERPT_CHAR_CAP,
} from "@/lib/thread-attach";

describe("thread attach", () => {
  it("inserts a bounded excerpt plus source link", () => {
    const { excerpt, truncated } = boundedExcerpt("hello world");
    const block = threadAttachBlock("s1", "Source", excerpt, truncated);
    expect(block).toContain("hello world");
    expect(block).toContain("Source thread: s1");
    expect(truncated).toBe(false);
  });

  it("truncates oversized excerpts with a notice", () => {
    const long = "a".repeat(THREAD_EXCERPT_CHAR_CAP + 50);
    const { excerpt, truncated } = boundedExcerpt(long);
    expect(truncated).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(THREAD_EXCERPT_CHAR_CAP + 20);
    expect(excerpt).toContain("truncated");
    const block = threadAttachBlock("s1", "Source", excerpt, truncated);
    expect(block).toContain("truncated");
  });

  it("blocks cross-project private attach for non-no-train models", () => {
    const project = { blockTrainingModels: true };
    expect(threadAttachAllowed(project, "may-train")).toBe(false);
    expect(threadAttachAllowed(project, "unknown")).toBe(false);
    expect(threadAttachAllowed(project, "no-train")).toBe(true);
  });

  it("allows attach when project does not block training", () => {
    const project = { blockTrainingModels: false };
    expect(threadAttachAllowed(project, "may-train")).toBe(true);
  });
});