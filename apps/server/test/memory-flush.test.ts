import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_SKILLS_DIR } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import { listProjectSkills } from "../src/services/agent-config/project-skills";
import { parseFlushAnswer, parseSkillSuggestion } from "../src/services/memory/memory-service";
import {
  createMemoryEnv,
  fakeInfo,
  fakeProviderInfo,
  type MemoryEnv,
  until,
} from "./support/memory-env";

/**
 * Pre-compaction memory flush (#84): compacting a long session distils durable knowledge into
 * staged entries (visible, editable, not yet memory), approval promotes them to per-project
 * durable memory a new session recalls, and the data-policy gate is consulted at flush time
 * for the model actually chosen. The utility model is the scripted one-shot port.
 */

// Each test drives several real SQLite + event-log compaction cycles. The root config gives
// the server suites 40 s; this keeps a standalone run on a busy machine the same.
vi.setConfig({ testTimeout: 40_000 });

const DISTILLED = [
  "- decision: Builds always run with pnpm, never npm (npm would rewrite the lockfile).",
  "- fact: The loader version is pinned in gradle.properties.",
  "- open_thread: The Gradle daemon still leaks memory on CI.",
  "- file_pointer: Build incantations live in docs/build.md.",
].join("\n");

const DISTILLED_LINES = DISTILLED.split("\n");

function longSession(env: MemoryEnv): string {
  const id = env.newSession();
  env.runTurn(id, "Set up the build. We decided builds must use pnpm, never npm.", "Done.");
  env.runTurn(id, "Pin the loader version in gradle.properties.", "Pinned it.");
  env.runTurn(id, "The Gradle daemon leaks memory on CI; track that.", "Noted.");
  return id;
}

const mayTrainInfo = () =>
  fakeProviderInfo("opencode", [
    {
      id: "free-mt",
      label: "Free MT",
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: {
        training: "may-train",
        retention: "unknown",
        source: "https://example.com/data-use",
        checkedAt: "2026-12-13",
      },
    },
  ]);

const noTrainInfo = () =>
  fakeProviderInfo("claude", [
    {
      id: "opus",
      label: "Opus",
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: {
        training: "no-train",
        retention: "unknown",
        source: "https://www.anthropic.com/legal/commercial-terms",
        checkedAt: "2026-12-13",
      },
    },
  ]);

describe("pre-compaction memory flush (#84)", () => {
  it("flushes before compaction into staged entries, then a new session recalls approved memory", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () => DISTILLED;

      const before = env.repo.get(session);
      expect(before.status).toBe("idle");
      await env.sessions.compact(session);

      // The compaction itself ran (its turn completed) and the flush happened before it:
      // exactly one utility call, on the chosen model, carrying the transcript.
      await until(() => env.repo.get(session).status === "idle");
      expect(env.calls.some((c) => c.name === "session.compact")).toBe(true);
      expect(env.oneShotCalls).toHaveLength(1);
      expect(env.oneShotCalls[0]).toMatchObject({ providerId: "fake", model: "fake-1" });
      expect(env.oneShotCalls[0]?.prompt).toContain("pnpm");

      // Staged, visible, inspectable — and not durable memory yet.
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      expect(staged.map((e) => e.kind)).toEqual([
        "decision",
        "fact",
        "open_thread",
        "file_pointer",
      ]);
      expect(staged[0]).toMatchObject({
        providerId: "fake",
        modelId: "fake-1",
        state: "staged",
        sourceSessionId: session,
      });
      expect(staged[0]?.sourceTurnIds.length).toBeGreaterThan(0);
      expect(staged[0]?.inputChars).toBeGreaterThan(0);
      expect(staged[0]?.outputChars).toBeGreaterThan(0);
      expect(env.memory.durableForProject(env.env.githubProject.id)).toEqual([]);
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /memory/i.test(i.title));
      expect(notice?.body).toContain("pnpm");

      // Editable while staged; distillation promotes an approved entry to durable memory and
      // a rejected one never becomes memory.
      const [first, , , fourth] = staged;
      if (!first || !fourth) throw new Error("expected staged entries to edit and reject");
      const edited = env.memory.update(first.id, {
        text: "Builds always run with pnpm (edited after review).",
      });
      expect(edited.text).toContain("edited after review");
      const durable = env.memory.approve(edited.id);
      expect(durable.state).toBe("durable");
      const rejected = env.memory.reject(fourth.id);
      expect(rejected.state).toBe("rejected");
      expect(env.memory.durableForProject(env.env.githubProject.id).map((e) => e.id)).toEqual([
        edited.id,
      ]);
      // Only staged entries can be edited or decided again.
      expect(() => env.memory.update(edited.id, { text: "too late" })).toThrow();
      expect(() => env.memory.approve(rejected.id)).toThrow();

      // A NEW session in the same project recalls the durable fact (launcher system prompt),
      // and another project of the same install does not get it.
      const fresh = env.newSession();
      const options = env.launcher.sessionOptions(env.repo.get(fresh));
      expect(options.systemPrompt).toContain("edited after review");
      expect(options.systemPrompt).not.toContain("docs/build.md");
      expect(env.memory.memoryNote(env.env.localProject.id)).toBeNull();
    } finally {
      await env.close();
    }
  });

  it("never sends a private transcript to a may-train model while the project blocks it", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.providers = [fakeInfo(), mayTrainInfo()];
      env.setUtilityModel("opencode", "free-mt");
      env.oneShotReply = () => DISTILLED;
      // The project blocks training models (the env default); consulted now, at flush time.
      expect(env.projects.get(env.env.githubProject.id).blockTrainingModels).toBe(true);

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      // No call reached the may-train model — indeed no call at all, there being no other
      // candidate — the skip is visible, nothing is staged, and compaction still ran.
      expect(env.oneShotCalls).toEqual([]);
      expect(env.memory.list({ projectId: env.env.githubProject.id })).toEqual([]);
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /may train/i.test(i.title));
      expect(notice).toBeDefined();
      expect(env.calls.some((c) => c.name === "session.compact")).toBe(true);

      // The gate is read at flush time, not snapshotted: once the owner allows training
      // models for this project, the same flush may use the model (and records its label).
      env.setBlockTrainingModels(false);
      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(env.oneShotCalls).toHaveLength(1);
      expect(env.oneShotCalls[0]).toMatchObject({ providerId: "opencode", model: "free-mt" });
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      expect(staged.length).toBeGreaterThan(0);
      expect(staged[0]?.dataPolicy.training).toBe("may-train");
      // …and the opted-in may-train run is audit-logged (#81), identifiers only.
      expect(env.logs.some((l) => l.includes("may-train model allowed by project opt-in"))).toBe(
        true,
      );
    } finally {
      await env.close();
    }
  });

  it("falls back to an allowed model instead of the blocked may-train choice", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.providers = [fakeInfo(), mayTrainInfo(), noTrainInfo()];
      env.setUtilityModel("opencode", "free-mt");
      env.oneShotReply = () => DISTILLED;

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      expect(env.oneShotCalls.map((c) => `${c.providerId}/${c.model}`)).toEqual(["claude/opus"]);
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      expect(staged[0]).toMatchObject({ providerId: "claude", modelId: "opus" });
      expect(staged[0]?.dataPolicy.training).toBe("no-train");
    } finally {
      await env.close();
    }
  });

  it("defers the flush while the utility provider is low on its remaining limit", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.providers = [fakeInfo(), noTrainInfo()];
      env.setUtilityModel("claude", "opus");
      env.oneShotReply = () => DISTILLED;
      const now = new Date().toISOString();
      env.rateLimits = [
        {
          provider: "claude",
          windowId: "weekly",
          label: "Weekly",
          status: "warning",
          usedPercent: 97,
          usedPercentAt: now,
          resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
          observedAt: now,
          stale: false,
        },
      ];

      // 3% left of the default 10% floor: nothing is sent, the deferral is visible, and the
      // compaction still runs — distillation never spends scarce limit budget (#84 addendum).
      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(env.oneShotCalls).toEqual([]);
      expect(env.memory.list({ projectId: env.env.githubProject.id })).toEqual([]);
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /deferred/i.test(i.title));
      expect(notice?.body).toContain("3% left");
      expect(env.calls.some((c) => c.name === "session.compact")).toBe(true);

      // Consulted again at the next flush: with the window back above the floor it runs.
      env.rateLimits = env.rateLimits.map((w) => ({
        ...w,
        usedPercent: 20,
        status: "ok" as const,
      }));
      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(env.oneShotCalls.map((c) => `${c.providerId}/${c.model}`)).toEqual(["claude/opus"]);
      expect(
        env.memory.list({ projectId: env.env.githubProject.id, state: "staged" }),
      ).toHaveLength(4);
    } finally {
      await env.close();
    }
  });

  it("auto-approves only low-risk kinds when autoApprove is on, and they stay retractable", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.settings.update({ memoryFlush: { enabled: true, autoApprove: true } });
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () => DISTILLED;

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      // Facts and file pointers are durable at once (still inbox-visible); decisions and open
      // threads always wait staged for a person.
      expect(env.memory.durableForProject(env.env.githubProject.id).map((e) => e.kind)).toEqual([
        "fact",
        "file_pointer",
      ]);
      expect(
        env.memory
          .list({ projectId: env.env.githubProject.id, state: "staged" })
          .map((e) => e.kind),
      ).toEqual(["decision", "open_thread"]);
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /auto-approved/i.test(i.title));
      expect(notice).toBeDefined();

      // An auto-approved entry that turns out wrong can be retracted; a staged decision cannot
      // be edited once decided, as before.
      const fact = env.memory.durableForProject(env.env.githubProject.id)[0];
      if (!fact) throw new Error("expected an auto-approved fact");
      env.memory.reject(fact.id);
      expect(env.memory.durableForProject(env.env.githubProject.id).map((e) => e.kind)).toEqual([
        "file_pointer",
      ]);
    } finally {
      await env.close();
    }
  });

  it("does not re-stage entries a later compaction distils again", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () => DISTILLED;

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(
        env.memory.list({ projectId: env.env.githubProject.id, state: "staged" }),
      ).toHaveLength(4);

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(
        env.memory.list({ projectId: env.env.githubProject.id, state: "staged" }),
      ).toHaveLength(4);
      expect(env.memory.list({ projectId: env.env.githubProject.id })).toHaveLength(4);
    } finally {
      await env.close();
    }
  });

  it("leaves compaction working when the flush fails", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () => {
        throw new Error("utility model unavailable");
      };

      // The flush is additive: compact answers and its turn completes as usual.
      await expect(env.sessions.compact(session)).resolves.toEqual({ status: "compacting" });
      await until(() => env.repo.get(session).status === "idle");
      expect(env.calls.some((c) => c.name === "session.compact")).toBe(true);
      expect(env.memory.list({ projectId: env.env.githubProject.id })).toEqual([]);
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /memory flush/i.test(i.title));
      expect(notice?.body).toContain("utility model unavailable");
    } finally {
      await env.close();
    }
  });

  it("caps what a flush sends and stages, and stays off until enabled", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () => DISTILLED;

      // Default off: compaction alone stages nothing and calls no model.
      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      expect(env.oneShotCalls).toEqual([]);
      expect(env.memory.list({ projectId: env.env.githubProject.id })).toEqual([]);

      const many = Array.from({ length: 20 }, (_, i) => `- fact: ${i} ${"x".repeat(200)}`).join(
        "\n",
      );
      env.oneShotReply = () => many;
      env.settings.update({
        memoryFlush: { enabled: true, maxEntriesPerFlush: 3, maxEntryChars: 50 },
      });
      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      expect(staged).toHaveLength(3);
      expect(staged.every((e) => e.text.length <= 50)).toBe(true);
      expect(staged[0]?.inputChars).toBeLessThanOrEqual(24_000);
    } finally {
      await env.close();
    }
  });

  it("stages a skill suggestion and writes nothing until a person approves it", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: release-check: the steps to check before a release, in order.",
        ].join("\n");

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      const suggestion = staged.find((e) => e.kind === "skill_suggestion");
      expect(suggestion?.text).toContain("release-check");
      expect(suggestion?.skillPath).toBeNull();
      // Staged only: no file exists anywhere in the project's skills folder.
      expect(existsSync(join(env.env.githubProject.path, PROJECT_SKILLS_DIR))).toBe(false);
      expect(listProjectSkills(env.env.githubProject.path)).toEqual([]);
      // The inbox notice shows the suggestion like every other staged entry.
      const notice = env.env.inbox
        .list({ projectId: env.env.githubProject.id })
        .find((i) => /memory/i.test(i.title));
      expect(notice?.body).toContain("[skill_suggestion]");

      // Rejecting it writes nothing either.
      env.memory.reject(suggestion?.id ?? "");
      expect(existsSync(join(env.env.githubProject.path, PROJECT_SKILLS_DIR))).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("parses every skill_suggestion spelling, keeps one suggestion per flush and keeps the caps", () => {
    const caps = { maxEntriesPerFlush: 8, maxEntryChars: 500 };
    // All spellings normalise; per flush only the first suggestion is kept (decision 284),
    // and the other kinds are untouched.
    expect(
      parseFlushAnswer(
        [
          "- skill_suggestion: alpha: first spelling.",
          "* skill-suggestion: beta: second spelling.",
          "- skill: gamma: shortest spelling.",
          "- Skill: delta: case does not matter.",
          "- decision: something else entirely.",
        ].join("\n"),
        caps,
      ),
    ).toEqual([
      { kind: "skill_suggestion", text: "alpha: first spelling." },
      { kind: "decision", text: "something else entirely." },
    ]);
    // A bullet with no kind tag stays a fact, as before.
    expect(parseFlushAnswer("- just a fact without a tag", caps)).toEqual([
      { kind: "fact", text: "just a fact without a tag" },
    ]);
    // At most one suggestion per flush (decision 284); the first proposal wins.
    expect(
      parseFlushAnswer(
        "- decision: keep me.\n- skill_suggestion: first: wins.\n- skill: second: dropped.",
        caps,
      ),
    ).toEqual([
      { kind: "decision", text: "keep me." },
      { kind: "skill_suggestion", text: "first: wins." },
    ]);
    // The one-suggestion cap holds even where the entry cap would allow more, and the entry
    // cap itself is untouched.
    expect(
      parseFlushAnswer(
        Array.from({ length: 10 }, (_, i) => `- skill_suggestion: n${i}: content ${i}.`).join("\n"),
        { maxEntriesPerFlush: 2, maxEntryChars: 50 },
      ),
    ).toHaveLength(1);
    expect(
      parseFlushAnswer(
        Array.from({ length: 10 }, (_, i) => `- fact: plain fact number ${i}.`).join("\n"),
        { maxEntriesPerFlush: 2, maxEntryChars: 50 },
      ),
    ).toHaveLength(2);
    expect(
      parseFlushAnswer(`- skill_suggestion: name: ${"x".repeat(200)}`, {
        maxEntriesPerFlush: 8,
        maxEntryChars: 50,
      })[0]?.text.length,
    ).toBeLessThanOrEqual(50);
  });

  it("parses a proposed skill name and content out of a suggestion's text", () => {
    expect(parseSkillSuggestion("release-check: the steps to check before a release.")).toEqual({
      name: "release-check",
      content: "the steps to check before a release.",
    });
    // Spaces in the proposed name become dashes; case is lowered; markdown trimmings go.
    expect(parseSkillSuggestion("## Release Check — the steps to check before a release.")).toEqual(
      {
        name: "release-check",
        content: "the steps to check before a release.",
      },
    );
    expect(parseSkillSuggestion("**build_docs**: how to build the docs site.")).toEqual({
      name: "build_docs",
      content: "how to build the docs site.",
    });
    // Content may continue on later lines; the first line names the skill.
    expect(parseSkillSuggestion("tidy-up:\nstep one\nstep two")).toEqual({
      name: "tidy-up",
      content: "step one\nstep two",
    });
    expect(parseSkillSuggestion("tidy-up: step one\nstep two")).toEqual({
      name: "tidy-up",
      content: "step one\nstep two",
    });
    // No readable name: null (the approval then refuses, leaving the entry staged).
    expect(parseSkillSuggestion("just some words, no separator")).toBeNull();
    expect(parseSkillSuggestion(".hidden: starts with a dot")).toBeNull();
  });

  it("never auto-approves a skill suggestion, even with autoApprove on", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.settings.update({ memoryFlush: { enabled: true, autoApprove: true } });
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: release-check: the steps to check before a release, in order.",
        ].join("\n");

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");

      // Facts and file pointers promote; the skill suggestion waits staged (decision 284),
      // and no file was written either.
      expect(env.memory.durableForProject(env.env.githubProject.id).map((e) => e.kind)).toEqual([
        "fact",
        "file_pointer",
      ]);
      expect(
        env.memory
          .list({ projectId: env.env.githubProject.id, state: "staged" })
          .map((e) => e.kind),
      ).toEqual(["decision", "open_thread", "skill_suggestion"]);
      expect(existsSync(join(env.env.githubProject.path, PROJECT_SKILLS_DIR))).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("approving a skill suggestion writes the SKILL.md once and records its path", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: release-check: the steps to check before a release, in order.",
        ].join("\n");

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      const suggestion = staged.find((e) => e.kind === "skill_suggestion");
      if (!suggestion) throw new Error("expected a staged skill_suggestion");

      const approved = env.memory.approve(suggestion.id);
      expect(approved.state).toBe("durable");
      const skillFile = join(
        env.env.githubProject.path,
        PROJECT_SKILLS_DIR,
        "release-check",
        "SKILL.md",
      );
      expect(approved.skillPath).toBe(skillFile);
      expect(existsSync(skillFile)).toBe(true);
      // listProjectSkills sees it, so the composer's `/` menu picks it up.
      const skills = listProjectSkills(env.env.githubProject.path);
      expect(skills.map((s) => s.name)).toEqual(["release-check"]);
      expect(skills[0]?.file).toBe(skillFile);
      // Exactly one file, written once: approving again is refused (it is durable now).
      expect(() => env.memory.approve(suggestion.id)).toThrow();
      expect(existsSync(skillFile)).toBe(true);

      // Rejecting (retracting) the approved suggestion removes nothing from disk: the file
      // the person approved stays; only the memory entry is dropped.
      const retracted = env.memory.reject(approved.id);
      expect(retracted.state).toBe("rejected");
      expect(existsSync(skillFile)).toBe(true);
    } finally {
      await env.close();
    }
  });

  it("refuses an invalid skill name without writing anything", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: this proposed name is far too long to be a skill name because it goes past the sixty-four character limit: more text here.",
        ].join("\n");

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      const suggestion = staged.find((e) => e.kind === "skill_suggestion");
      if (!suggestion) throw new Error("expected a staged skill_suggestion");
      // The approval is refused with a visible reason (the text names no valid skill), the
      // entry stays staged, and no file exists under the project's skills folder.
      expect(() => env.memory.approve(suggestion.id)).toThrow(/does not name a skill/i);
      expect(env.memory.get(suggestion.id).state).toBe("staged");
      expect(env.memory.get(suggestion.id).skillPath).toBeNull();
      expect(existsSync(join(env.env.githubProject.path, PROJECT_SKILLS_DIR))).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("refuses a skill suggestion whose name already exists, without overwriting it", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: release-check: the steps to check before a release, in order.",
        ].join("\n");
      // The skill already exists from an earlier approval.
      const existing = join(
        env.env.githubProject.path,
        PROJECT_SKILLS_DIR,
        "release-check",
        "SKILL.md",
      );
      mkdirSync(join(existing, ".."), { recursive: true });
      writeFileSync(existing, "# The original", "utf8");

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      const suggestion = staged.find((e) => e.kind === "skill_suggestion");
      if (!suggestion) throw new Error("expected a staged skill_suggestion");

      expect(() => env.memory.approve(suggestion.id)).toThrow(/already exists/);
      expect(env.memory.get(suggestion.id).state).toBe("staged");
      // The original file is untouched.
      expect(readFileSync(existing, "utf8")).toBe("# The original");
    } finally {
      await env.close();
    }
  });

  it("leaves the entry staged with a visible error when the skill write fails", async () => {
    const env = createMemoryEnv();
    try {
      const session = longSession(env);
      env.enableFlush();
      env.setUtilityModel("fake", "fake-1");
      env.oneShotReply = () =>
        [
          ...DISTILLED_LINES,
          "- skill_suggestion: release-check: the steps to check before a release, in order.",
        ].join("\n");
      // A file occupies the skills folder's own path, so creating the skill's folder under
      // it fails on this platform.
      mkdirSync(join(env.env.githubProject.path, ".codeden"), { recursive: true });
      writeFileSync(
        join(env.env.githubProject.path, PROJECT_SKILLS_DIR),
        "a file, not a folder",
        "utf8",
      );

      await env.sessions.compact(session);
      await until(() => env.repo.get(session).status === "idle");
      const staged = env.memory.list({ projectId: env.env.githubProject.id, state: "staged" });
      const suggestion = staged.find((e) => e.kind === "skill_suggestion");
      if (!suggestion) throw new Error("expected a staged skill_suggestion");

      expect(() => env.memory.approve(suggestion.id)).toThrow(/failed/i);
      expect(env.memory.get(suggestion.id).state).toBe("staged");
      expect(env.memory.get(suggestion.id).skillPath).toBeNull();
    } finally {
      await env.close();
    }
  });
});
