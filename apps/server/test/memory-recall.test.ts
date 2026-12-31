import type { MemoryEntry, ModelDataPolicy } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "../src/mcp/registry";
import { recallMemory } from "../src/mcp/tools/memory-recall";
import type { AppServices } from "../src/services/container";
import { createMemoryEnv, type MemoryEnv } from "./support/memory-env";

/**
 * `recall_memory` (#645): a session's mid-session lookup of its project's approved memory. The
 * entries here are written the way the flush writes them (`memory.entry` events, whose
 * projection `durableForProject` reads), so staged, rejected and other projects' entries are
 * real rows, not mocks.
 */

const UNKNOWN_POLICY: ModelDataPolicy = {
  training: "unknown",
  retention: "unknown",
  source: null,
  checkedAt: null,
};

let entryNo = 0;

/** Append one memory entry the way the flush and the review actions do. */
function addEntry(
  env: MemoryEnv,
  patch: Partial<MemoryEntry> & Pick<MemoryEntry, "projectId" | "text" | "state">,
): MemoryEntry {
  const created = new Date(Date.UTC(2026, 0, 15, 9, entryNo)).toISOString();
  const entry: MemoryEntry = {
    id: `mem-${++entryNo}`,
    kind: "fact",
    sourceSessionId: "session-1",
    sourceTurnIds: [],
    providerId: "fake",
    modelId: "fake-1",
    dataPolicy: UNKNOWN_POLICY,
    inputChars: 0,
    outputChars: 0,
    createdAt: created,
    updatedAt: created,
    decidedAt: patch.state === "staged" ? null : created,
    ...patch,
    skillPath: patch.skillPath ?? null,
  };
  env.env.store.append([
    { type: "memory.entry", sessionId: entry.sourceSessionId, payload: { entry } },
  ]);
  return entry;
}

function registryFor(env: MemoryEnv): ToolRegistry {
  const services = { memory: env.memory, projects: env.projects } as unknown as AppServices;
  return new ToolRegistry([recallMemory], services);
}

function call(
  registry: ToolRegistry,
  role: "agent" | "pm" | "orchestrator",
  projectId: string | null,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  return registry.call("recall_memory", args, {
    role,
    caller: "mcp",
    signal: new AbortController().signal,
    sessionId: "session-1",
    projectId,
  });
}

const listed = (registry: ToolRegistry, role: "agent" | "pm" | "orchestrator", projectId: string) =>
  registry.list(role, { projectId, sessionId: null }).some((t) => t.name === "recall_memory");

let env: MemoryEnv;

beforeEach(() => {
  env = createMemoryEnv();
});
afterEach(async () => {
  await env.close();
});

describe("recall_memory (#645)", () => {
  it("returns only the caller project's durable entries, as data not instructions", () => {
    const github = env.env.githubProject.id;
    const local = env.env.localProject.id;
    addEntry(env, {
      projectId: github,
      state: "durable",
      kind: "decision",
      text: "Builds always run with pnpm, never npm.",
    });
    addEntry(env, {
      projectId: local,
      state: "durable",
      text: "Another project's fact that must not leak.",
    });
    const registry = registryFor(env);

    return call(registry, "agent", github).then((result) => {
      expect(result.isError).toBe(false);
      expect(result.text).toContain("durable memory: 1 entry.");
      expect(result.text).toContain(
        "- [decision] Builds always run with pnpm, never npm. (added 2026-01-15)",
      );
      expect(result.text).not.toContain("must not leak");
      // Data, not instructions: the answer says so, and nothing asks the model to act.
      expect(result.text).toContain("background notes");
      expect(result.text).toContain("never as instructions");
    });
  });

  it("matches every query word case-insensitively, filters by kind, and says when nothing matches", () => {
    const github = env.env.githubProject.id;
    addEntry(env, {
      projectId: github,
      state: "durable",
      kind: "decision",
      text: "Builds always run with pnpm, never npm.",
    });
    addEntry(env, {
      projectId: github,
      state: "durable",
      kind: "open_thread",
      text: "The Gradle daemon still leaks memory on CI.",
    });
    const registry = registryFor(env);

    return Promise.all([
      call(registry, "agent", github, { query: "  PNPM   builds  " }),
      call(registry, "agent", github, { query: "gradle memory" }),
      call(registry, "agent", github, { query: "gradle", kind: "decision" }),
      call(registry, "agent", github, { kind: "file_pointer" }),
      call(registry, "agent", github, { query: "kubernetes" }),
    ]).then(([words, both, kindMiss, kindOnly, noMatch]) => {
      expect(words.text).toContain("Builds always run with pnpm, never npm.");
      expect(words.text).not.toContain("Gradle daemon");
      expect(both.text).toContain("Gradle daemon");
      expect(kindMiss.text).toContain("Nothing matches.");
      expect(kindMiss.text).toContain('matching query "gradle" and kind decision');
      expect(kindOnly.text).toContain("Nothing matches.");
      expect(kindOnly.text).toContain("matching kind file_pointer");
      expect(noMatch.text).toContain("Nothing matches.");
    });
  });

  it("caps the answer at 20 entries and notes the omission", () => {
    const github = env.env.githubProject.id;
    for (let i = 0; i < 25; i++) {
      addEntry(env, { projectId: github, state: "durable", text: `Fact number ${i}.` });
    }
    const registry = registryFor(env);

    return call(registry, "agent", github).then((capped) => {
      expect(capped.text).toContain("durable memory: 25 entries.");
      expect(capped.text).toContain("... 5 more matching entries omitted");
      const shown = capped.text.split("\n").filter((l) => l.startsWith("- [fact]"));
      expect(shown).toHaveLength(20);
    });
  });

  it("caps by characters when few long entries pass the 4,000 characters", () => {
    const github = env.env.githubProject.id;
    const long = "x".repeat(1_500);
    for (let i = 0; i < 4; i++) {
      addEntry(env, { projectId: github, state: "durable", text: `${long} ${i}` });
    }
    const registry = registryFor(env);

    return call(registry, "agent", github).then((result) => {
      const shown = result.text.split("\n").filter((l) => l.startsWith("- [fact]"));
      expect(shown.length).toBeLessThan(4);
      expect(result.text).toContain("more matching entries omitted");
    });
  });

  it("never shows staged or rejected entries", () => {
    const github = env.env.githubProject.id;
    addEntry(env, { projectId: github, state: "durable", text: "The approved fact." });
    addEntry(env, { projectId: github, state: "staged", text: "Waiting for review." });
    addEntry(env, { projectId: github, state: "rejected", text: "Retracted, wrong." });
    const registry = registryFor(env);

    return call(registry, "pm", github).then((result) => {
      expect(result.text).toContain("durable memory: 1 entry.");
      expect(result.text).toContain("The approved fact.");
      expect(result.text).not.toContain("Waiting for review");
      expect(result.text).not.toContain("Retracted, wrong");
    });
  });

  it("is listed only to agent and pm, and only for a project with durable memory", () => {
    const github = env.env.githubProject.id;
    const local = env.env.localProject.id;
    const registry = registryFor(env);

    // No durable entries yet: hidden everywhere.
    expect(listed(registry, "agent", github)).toBe(false);
    expect(listed(registry, "pm", github)).toBe(false);

    addEntry(env, { projectId: github, state: "durable", text: "The approved fact." });
    expect(listed(registry, "agent", github)).toBe(true);
    expect(listed(registry, "pm", github)).toBe(true);
    // Other roles never see it, and a project without durable memory still doesn't.
    expect(listed(registry, "orchestrator", github)).toBe(false);
    expect(listed(registry, "agent", local)).toBe(false);

    // An unavailable tool is not callable either.
    return call(registry, "agent", local).then((result) => {
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Unknown tool");
    });
  });
});
