import { describe, expect, it } from "vitest";
import {
  ACTIVE_TURNS_MAX,
  AcpSecretKey,
  acpSecretKey,
  CustomModel,
  defaultSettings,
  ModelRef,
  parseAcpSecretKey,
  routerSecretKey,
  SecretKey,
  Settings,
  speechExcerpt,
} from "../src";

describe("Settings.appearance.language", () => {
  it("defaults to English, so older settings files still parse", () => {
    expect(defaultSettings().appearance.language).toBe("en");
    expect(Settings.parse({ appearance: { theme: "light" } }).appearance.language).toBe("en");
  });

  it("round-trips the supported languages and rejects others", () => {
    for (const language of ["en", "pt-BR"] as const) {
      const parsed = Settings.parse({ appearance: { language } });
      expect(parsed.appearance.language).toBe(language);
      expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    }
    expect(() => Settings.parse({ appearance: { language: "fr" } })).toThrow();
  });
});

describe("Settings.providers.disabled", () => {
  it("starts with Antigravity and Capy off, round-trips provider ids and rejects malformed ones", () => {
    expect(defaultSettings().providers.disabled).toEqual(["antigravity", "capy"]);
    const parsed = Settings.parse({ providers: { disabled: ["cursor", "antigravity"] } });
    expect(parsed.providers.disabled).toEqual(["cursor", "antigravity"]);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // Turning it on is just taking it off the list.
    expect(Settings.parse({ providers: { disabled: [] } }).providers.disabled).toEqual([]);
    expect(() => Settings.parse({ providers: { disabled: ["Not A Provider"] } })).toThrow();
  });
});

describe("Settings.providers.servicesOff", () => {
  it("starts empty, round-trips services and rejects malformed ones", () => {
    expect(defaultSettings().providers.servicesOff).toEqual([]);
    const parsed = Settings.parse({ providers: { servicesOff: ["pi/freepi"] } });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(() => Settings.parse({ providers: { servicesOff: ["freepi"] } })).toThrow();
  });
});

describe("Settings.providers.repositoryAgentConfig", () => {
  it("defaults to off, and round-trips the person's allowance", () => {
    expect(defaultSettings().providers.repositoryAgentConfig).toBe(false);
    const on = Settings.parse({ providers: { repositoryAgentConfig: true } });
    expect(on.providers.repositoryAgentConfig).toBe(true);
    expect(Settings.parse(JSON.parse(JSON.stringify(on)))).toEqual(on);
    expect(Settings.safeParse({ providers: { repositoryAgentConfig: "yes" } }).success).toBe(false);
  });
});

describe("Settings.providers.acpAgents", () => {
  it("defaults to none, round-trips registered agents and fills optional parts", () => {
    expect(defaultSettings().providers.acpAgents).toEqual([]);
    const parsed = Settings.parse({
      providers: {
        acpAgents: [
          { id: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"] },
          {
            id: "grok",
            label: "Grok",
            command: "grok",
            envKeys: ["XAI_API_KEY", "GROK_HOME"],
          },
        ],
      },
    });
    expect(parsed.providers.acpAgents[0]).toEqual({
      id: "gemini",
      label: "Gemini CLI",
      command: "gemini",
      args: ["--acp"],
      envKeys: [],
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // A settings file from before ACP agents existed still loads.
    expect(Settings.parse({ providers: { disabled: [] } }).providers.acpAgents).toEqual([]);
  });

  it("rejects a missing command, a malformed or duplicate id, and bad env names", () => {
    const agent = { id: "gemini", label: "Gemini", command: "gemini" };
    expect(() =>
      Settings.parse({ providers: { acpAgents: [{ ...agent, command: " " }] } }),
    ).toThrow();
    expect(() =>
      Settings.parse({ providers: { acpAgents: [{ ...agent, id: "Not A Slug" }] } }),
    ).toThrow();
    expect(() => Settings.parse({ providers: { acpAgents: [agent, { ...agent }] } })).toThrow(
      /unique/,
    );
    expect(() =>
      Settings.parse({ providers: { acpAgents: [{ ...agent, envKeys: ["not-an-env"] }] } }),
    ).toThrow();
    expect(() =>
      Settings.parse({ providers: { acpAgents: [{ ...agent, envKeys: ["A", "A"] }] } }),
    ).toThrow(/unique/);
    expect(() =>
      Settings.parse({ providers: { acpAgents: [{ ...agent, envKeys: ["CODEDEN_HOME"] }] } }),
    ).toThrow(/CodeDen/);
  });
});

describe("ACP secret keys", () => {
  it("names a keychain entry per agent env var, and parses it back", () => {
    expect(acpSecretKey("gemini", "GEMINI_API_KEY")).toBe("acp.gemini.GEMINI_API_KEY");
    expect(parseAcpSecretKey("acp.gemini.GEMINI_API_KEY")).toEqual({
      agentId: "gemini",
      env: "GEMINI_API_KEY",
    });
    expect(AcpSecretKey.parse("acp.my-agent.X")).toBe("acp.my-agent.X");
    expect(SecretKey.parse("github.token")).toBe("github.token");
    expect(parseAcpSecretKey("github.token")).toBeUndefined();
    expect(AcpSecretKey.safeParse("acp.gemini.lower").success).toBe(false);
  });
});

describe("Settings.models", () => {
  it("defaults to no favourites or hidden models, so older settings files still parse", () => {
    expect(defaultSettings().models).toEqual({ favorites: [], hidden: {}, custom: {} });
    const older = { providers: { agent: { provider: "codex", model: "default" } } };
    expect(Settings.parse(older).models).toEqual({ favorites: [], hidden: {}, custom: {} });
    // Saved with favourites only, before hidden models existed.
    const withFavorites = { models: { favorites: [{ provider: "claude", model: "opus" }] } };
    expect(Settings.parse(withFavorites).models.hidden).toEqual({});
    // Saved before custom models existed.
    const withHidden = { models: { favorites: [], hidden: { codex: ["gpt-5.5-terra"] } } };
    expect(Settings.parse(withHidden).models.custom).toEqual({});
  });

  it("round-trips custom model ids by provider, with optional labels", () => {
    const custom = {
      claude: [{ id: "claude-opus-6-preview", label: "Opus 6 preview" }, { id: "my-proxy-model" }],
      codex: [],
    };
    const parsed = Settings.parse({ models: { custom } });
    expect(parsed.models.custom).toEqual(custom);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // Ids and labels are trimmed.
    expect(CustomModel.parse({ id: "  x-1 ", label: " X " })).toEqual({ id: "x-1", label: "X" });
  });

  it("rejects empty, duplicate and malformed custom models", () => {
    expect(CustomModel.safeParse({ id: "   " }).success).toBe(false);
    expect(CustomModel.safeParse({ id: "x", label: "" }).success).toBe(false);
    expect(() =>
      Settings.parse({ models: { custom: { codex: [{ id: "a" }, { id: "a" }] } } }),
    ).toThrow(/unique/);
    expect(() =>
      Settings.parse({ models: { custom: { "Not A Provider": [{ id: "x" }] } } }),
    ).toThrow();
  });

  it("round-trips favourites as provider and model pairs, in order", () => {
    const favorites = [
      { provider: "codex", model: "gpt-6.1-sol" },
      { provider: "claude", model: "opus" },
    ];
    const parsed = Settings.parse({ models: { favorites } });
    expect(parsed.models.favorites).toEqual(favorites);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("round-trips hidden model ids by provider", () => {
    const hidden = { codex: ["gpt-5.5-terra", "gpt-5.6-luna-mini"], claude: [] };
    const parsed = Settings.parse({ models: { hidden } });
    expect(parsed.models.hidden).toEqual(hidden);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("rejects malformed entries", () => {
    expect(ModelRef.safeParse({ provider: "codex", model: "" }).success).toBe(false);
    expect(ModelRef.safeParse({ provider: "Not A Provider", model: "x" }).success).toBe(false);
    expect(() => Settings.parse({ models: { favorites: [{ model: "opus" }] } })).toThrow();
    expect(() => Settings.parse({ models: { hidden: { codex: [""] } } })).toThrow();
    expect(() => Settings.parse({ models: { hidden: { "Not A Provider": ["x"] } } })).toThrow();
  });
});

describe("Settings.providers.<role>.models", () => {
  it("defaults to no list and round-trips ordered models with their effort", () => {
    expect(defaultSettings().providers.pm.models).toEqual([]);
    const models = [
      { provider: "opencode", model: "opencode/some-free", effort: null },
      { provider: "opencode", model: "opencode-go/other-free", effort: "high" },
    ];
    const parsed = Settings.parse({ providers: { pm: { models } } });
    expect(parsed.providers.pm.models).toEqual(models);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // A settings file from before the list existed still loads.
    expect(
      Settings.parse({ providers: { pm: { provider: "codex" } } }).providers.pm.models,
    ).toEqual([]);
  });

  it("rejects malformed entries", () => {
    expect(() => Settings.parse({ providers: { pm: { models: [{ model: "x" }] } } })).toThrow();
    expect(() =>
      Settings.parse({ providers: { pm: { models: [{ provider: "codex", model: "" }] } } }),
    ).toThrow();
  });

  it("round-trips a project's own lists, which default to none", () => {
    expect(defaultSettings().providers.projectModels).toEqual({});
    const projectModels = {
      p1: {
        pm: [{ provider: "opencode", model: "opencode/a", effort: "high" }],
        agent: [{ provider: "codex", model: "gpt-5.5", effort: null }],
      },
    };
    const parsed = Settings.parse({ providers: { projectModels } });
    expect(parsed.providers.projectModels.p1).toMatchObject(projectModels.p1);
    // A project entry without a role list gets an empty one, not a missing one.
    expect(parsed.providers.projectModels.p1?.orchestrator).toEqual([]);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});

describe("Settings.voice.readAloud.content", () => {
  it("defaults to a TL;DR, so settings files from before it existed still load", () => {
    const old = Settings.parse({
      voice: { readAloud: { enabled: true, engine: "elevenlabs" } },
      utilityModel: { jobs: { readAloudSummary: false } },
    });
    expect(old.voice.readAloud.content).toBe("summary");
    expect(old.voice.readAloud.engine).toBe("elevenlabs");
    expect(old.utilityModel.jobs.readAloudSummary).toBe(false);
    expect(defaultSettings().voice.readAloud.content).toBe("summary");
    expect(old.voice.readAloud.announceSpeaker).toBe(true);
  });

  it("round-trips both modes and rejects others", () => {
    for (const content of ["summary", "full"] as const) {
      const parsed = Settings.parse({ voice: { readAloud: { content } } });
      expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
      expect(parsed.voice.readAloud.content).toBe(content);
    }
    expect(() => Settings.parse({ voice: { readAloud: { content: "everything" } } })).toThrow();
    const quiet = Settings.parse({ voice: { readAloud: { announceSpeaker: false } } });
    expect(Settings.parse(JSON.parse(JSON.stringify(quiet))).voice.readAloud.announceSpeaker).toBe(
      false,
    );
  });
});

describe("Settings.search.saved", () => {
  it("defaults to no saved searches, so older settings files still parse", () => {
    expect(defaultSettings().search).toEqual({ saved: [] });
    expect(Settings.parse({ models: { favorites: [] } }).search).toEqual({ saved: [] });
  });

  it("round-trips saved transcript searches with their filters", () => {
    const saved = [
      {
        id: "saved_1",
        name: "Webhook retries",
        q: "webhook retry",
        projectId: "p1",
        includeArchived: false,
        createdAt: "2026-12-15T10:00:00.000Z",
      },
    ];
    const parsed = Settings.parse({ search: { saved } });
    expect(parsed.search.saved).toEqual(saved);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(() => Settings.parse({ search: { saved: [{ ...saved[0], name: "" }] } })).toThrow();
    expect(() => Settings.parse({ search: { saved: [saved[0], saved[0]] } })).toThrow(/unique/);
  });
});

describe("Settings.voice.manualReadAloud", () => {
  it("defaults to on, 1x and skipping code, so settings files from before it still load", () => {
    // A settings file written before the option existed, with finished-turn read-aloud off.
    const old = Settings.parse({
      voice: { readAloud: { enabled: false, engine: "browser", voice: null } },
    });
    expect(old.voice.manualReadAloud).toEqual({ enabled: true, rate: 1, skipCode: true });
    expect(old.voice.readAloud.enabled).toBe(false);
    expect(defaultSettings().voice.manualReadAloud.enabled).toBe(true);
  });

  it("round-trips its values and keeps the rate within 0.75x to 2x", () => {
    const parsed = Settings.parse({
      voice: { manualReadAloud: { enabled: false, rate: 1.5, skipCode: false } },
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(parsed.voice.manualReadAloud).toEqual({ enabled: false, rate: 1.5, skipCode: false });
    expect(
      Settings.parse({ voice: { manualReadAloud: { rate: 0.75 } } }).voice.manualReadAloud.rate,
    ).toBe(0.75);
    expect(
      Settings.parse({ voice: { manualReadAloud: { rate: 2 } } }).voice.manualReadAloud.rate,
    ).toBe(2);
    expect(() => Settings.parse({ voice: { manualReadAloud: { rate: 0.5 } } })).toThrow();
    expect(() => Settings.parse({ voice: { manualReadAloud: { rate: 2.5 } } })).toThrow();
  });
});

describe("Settings.providers.routers", () => {
  it("defaults to no routers, so older settings files still parse", () => {
    expect(defaultSettings().providers.routers).toEqual([]);
    expect(
      Settings.parse({ providers: { agent: { provider: "codex" } } }).providers.routers,
    ).toEqual([]);
  });

  it("round-trips routers with their cached models and last discovery", () => {
    const routers = [
      {
        id: "freellmapi",
        name: "FreeLLMAPI",
        baseUrl: "https://freellmapi.example/v1",
        models: [{ id: "gpt-6.1-sol", label: "GPT 6.1 Sol", contextWindow: 400000 }],
        modelsAt: "2026-12-16T10:00:00.000Z",
        modelsError: null,
      },
      {
        id: "router-9router",
        name: "9Router",
        baseUrl: "http://127.0.0.1:20128/v1",
        models: [],
        modelsAt: null,
        modelsError: "Could not reach http://127.0.0.1:20128/v1 (ECONNREFUSED)",
      },
    ];
    const parsed = Settings.parse({ providers: { routers } });
    expect(parsed.providers.routers).toEqual(routers);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("keeps API keys out of settings, even when a caller passes one", () => {
    const parsed = Settings.parse({
      providers: {
        routers: [
          {
            id: "freellmapi",
            name: "FreeLLMAPI",
            baseUrl: "https://freellmapi.example/v1",
            apiKey: "sk-must-not-be-stored",
          },
        ],
      },
    });
    expect(JSON.stringify(parsed)).not.toContain("sk-must-not-be-stored");
    expect(parsed.providers.routers[0]).not.toHaveProperty("apiKey");
  });

  it("rejects malformed routers", () => {
    const base = { id: "freellmapi", name: "FreeLLMAPI", baseUrl: "https://x.example/v1" };
    expect(
      Settings.safeParse({ providers: { routers: [{ ...base, id: "Not An Id" }] } }).success,
    ).toBe(false);
    expect(
      Settings.safeParse({ providers: { routers: [{ ...base, baseUrl: "not a url" }] } }).success,
    ).toBe(false);
    expect(Settings.safeParse({ providers: { routers: [{ ...base, name: "  " }] } }).success).toBe(
      false,
    );
  });

  it("names a router's keychain entry after its id", () => {
    expect(routerSecretKey("freellmapi")).toBe("router.freellmapi.apiKey");
  });
});

describe("speechExcerpt", () => {
  it("keeps whole leading sentences that fit", () => {
    expect(speechExcerpt("One. Two is here! Three?", 20)).toBe("One. Two is here!");
    expect(speechExcerpt("One. Two. Three.", 100, 2)).toBe("One. Two.");
  });

  it("cuts a single over-long sentence at a word with an ellipsis", () => {
    const out = speechExcerpt(`${"word ".repeat(100)}end.`, 50);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith("word...")).toBe(true);
  });
});

describe("Settings.limits", () => {
  it("caps agent sessions at 4 by default, so settings files from before it existed still load", () => {
    expect(defaultSettings().limits.maxActiveSessions).toBe(4);
    expect(Settings.parse({ worktrees: { cleanup: false } }).limits.maxActiveSessions).toBe(4);
  });

  it("round-trips the cap and rejects values outside it", () => {
    const parsed = Settings.parse({ limits: { maxActiveSessions: 8 } });
    expect(parsed.limits.maxActiveSessions).toBe(8);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(Settings.safeParse({ limits: { maxActiveSessions: 0 } }).success).toBe(false);
    expect(Settings.safeParse({ limits: { maxActiveSessions: 2.5 } }).success).toBe(false);
    expect(Settings.safeParse({ limits: { maxActiveSessions: "four" } }).success).toBe(false);
  });
});

describe("Settings.attachments", () => {
  it("defaults to the limits that applied before they were settings, and round-trips raised ones", () => {
    expect(defaultSettings().attachments).toEqual({ maxFileMb: 20, maxTotalMb: 0 });
    const raised = Settings.parse({ attachments: { maxFileMb: 500, maxTotalMb: 2000 } });
    expect(raised.attachments).toEqual({ maxFileMb: 500, maxTotalMb: 2000 });
    expect(Settings.parse(JSON.parse(JSON.stringify(raised)))).toEqual(raised);
    for (const maxFileMb of [0, 501, 1.5]) {
      expect(Settings.safeParse({ attachments: { maxFileMb } }).success).toBe(false);
    }
    for (const maxTotalMb of [-1, 2001, 1.5]) {
      expect(Settings.safeParse({ attachments: { maxTotalMb } }).success).toBe(false);
    }
  });
});

describe("Settings.limits", () => {
  it("lets Automatic pick the build lanes by default, so older settings files still load", () => {
    expect(defaultSettings().limits.buildLanes).toBe("auto");
    expect(Settings.parse({ worktrees: { cleanup: false } }).limits.buildLanes).toBe("auto");
  });

  it("round-trips a lane count and rejects nonsense", () => {
    const parsed = Settings.parse({ limits: { buildLanes: 3 } });
    expect(parsed.limits.buildLanes).toBe(3);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(Settings.safeParse({ limits: { buildLanes: 0 } }).success).toBe(false);
    expect(Settings.safeParse({ limits: { buildLanes: 1.5 } }).success).toBe(false);
    expect(Settings.safeParse({ limits: { buildLanes: "many" } }).success).toBe(false);
  });
});

describe("Settings.sessions", () => {
  it("turns PR feedback on by default, so settings files from before it existed still load", () => {
    expect(defaultSettings().sessions).toEqual({
      prFeedback: true,
      autoMergeFix: true,
      autoRetry: true,
      maxActiveTurns: "auto",
      providerIdleSuspendMinutes: 15,
      providerIdleSuspendExemptRoles: ["orchestrator", "pm"],
      providerIdleSuspendMemoryReserveMiB: 4096,
      autoCompact: {
        thresholdPercent: null,
        idleMinutes: null,
        roleMaxTokens: { orchestrator: null, pm: null, agent: null },
        largeContextMaxTokens: null,
        idleMinTokens: null,
      },
    });
    expect(Settings.parse({ worktrees: { cleanup: false } }).sessions.prFeedback).toBe(true);
    // Saved before automatic retries existed.
    expect(Settings.parse({ sessions: { prFeedback: false } }).sessions.autoRetry).toBe(true);
    // Saved before auto-compaction existed: provider default, idle compaction off.
    expect(Settings.parse({ sessions: {} }).sessions.autoCompact).toEqual({
      thresholdPercent: null,
      idleMinutes: null,
      roleMaxTokens: { orchestrator: null, pm: null, agent: null },
      largeContextMaxTokens: null,
      idleMinTokens: null,
    });
  });

  it("round-trips the auto-compact threshold and idle minutes", () => {
    const parsed = Settings.parse({
      sessions: { autoCompact: { thresholdPercent: 70, idleMinutes: 60 } },
    });
    expect(parsed.sessions.autoCompact).toMatchObject({ thresholdPercent: 70, idleMinutes: 60 });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // Turning one part back off leaves the other as it was.
    expect(
      Settings.parse({ sessions: { autoCompact: { thresholdPercent: null, idleMinutes: 15 } } })
        .sessions.autoCompact,
    ).toMatchObject({ thresholdPercent: null, idleMinutes: 15 });
  });

  it("round-trips the role caps, large-context cap and idle floor", () => {
    const autoCompact = {
      roleMaxTokens: { orchestrator: 200_000, pm: 120_000, agent: 160_000 },
      largeContextMaxTokens: 3_000_000,
      idleMinTokens: 60_000,
    };
    const parsed = Settings.parse({ sessions: { autoCompact } });
    expect(parsed.sessions.autoCompact).toMatchObject(autoCompact);
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(
      Settings.safeParse({ sessions: { autoCompact: { roleMaxTokens: { pm: 100 } } } }).success,
    ).toBe(false);
  });

  it("rejects a threshold or idle wait outside its range", () => {
    for (const thresholdPercent of [0, 101, 70.5, "70"]) {
      expect(Settings.safeParse({ sessions: { autoCompact: { thresholdPercent } } }).success).toBe(
        false,
      );
    }
    for (const idleMinutes of [0, 1441, 1.5, "60"]) {
      expect(Settings.safeParse({ sessions: { autoCompact: { idleMinutes } } }).success).toBe(
        false,
      );
    }
  });

  it("round-trips the switch", () => {
    const off = Settings.parse({ sessions: { prFeedback: false } });
    expect(Settings.parse(JSON.parse(JSON.stringify(off)))).toEqual(off);
    expect(off.sessions.prFeedback).toBe(false);
    expect(Settings.safeParse({ sessions: { prFeedback: "yes" } }).success).toBe(false);
    // The Merge button's automatic conflict fix is on by default, like PR feedback.
    expect(Settings.parse({}).sessions.autoMergeFix).toBe(true);
    const noFix = Settings.parse({ sessions: { autoMergeFix: false } });
    expect(Settings.parse(JSON.parse(JSON.stringify(noFix)))).toEqual(noFix);
    expect(noFix.sessions.autoMergeFix).toBe(false);
    expect(Settings.safeParse({ sessions: { autoMergeFix: "yes" } }).success).toBe(false);
  });

  it("defaults the shared turn limit to Automatic and round-trips a number", () => {
    expect(defaultSettings().sessions.maxActiveTurns).toBe("auto");
    const one = Settings.parse({ sessions: { maxActiveTurns: 1 } });
    expect(one.sessions.maxActiveTurns).toBe(1);
    expect(Settings.parse(JSON.parse(JSON.stringify(one)))).toEqual(one);
    expect(Settings.parse({ sessions: { maxActiveTurns: "auto" } }).sessions.maxActiveTurns).toBe(
      "auto",
    );
    for (const bad of [0, -1, ACTIVE_TURNS_MAX + 1, 2.5, "many"]) {
      expect(Settings.safeParse({ sessions: { maxActiveTurns: bad } }).success).toBe(false);
    }
  });
});

describe("Settings.attachments", () => {
  it("defaults to 20 MB per file and no total cap, takes up to 500 MB, and still parses settings saved before it", () => {
    expect(defaultSettings().attachments).toEqual({ maxFileMb: 20, maxTotalMb: 0 });
    const raised = Settings.parse({ attachments: { maxFileMb: 500 } });
    expect(raised.attachments.maxFileMb).toBe(500);
    expect(Settings.parse(JSON.parse(JSON.stringify(raised)))).toEqual(raised);
    for (const maxFileMb of [0, 501, 1.5]) {
      expect(Settings.safeParse({ attachments: { maxFileMb } }).success).toBe(false);
    }
  });
});

describe("Settings.storage", () => {
  it("defaults to daily upkeep, compacting after 7 days and pruning after 90, chat history kept", () => {
    expect(defaultSettings().storage).toEqual({
      autoMaintain: true,
      compactAfterDays: 7,
      pruneAfterDays: 90,
      pruneChatHistory: false,
      maxEventPayloadBytes: 262_144,
    });
    // A settings file written before database upkeep existed still loads.
    expect(Settings.parse({ worktrees: { cleanup: false } }).storage).toEqual(
      defaultSettings().storage,
    );
  });

  it("round-trips a partial patch", () => {
    const parsed = Settings.parse({
      storage: {
        compactAfterDays: 14,
        pruneAfterDays: 30,
        pruneChatHistory: true,
        maxEventPayloadBytes: 64 * 1024,
      },
    });
    expect(parsed.storage).toEqual({
      autoMaintain: true,
      compactAfterDays: 14,
      pruneAfterDays: 30,
      pruneChatHistory: true,
      maxEventPayloadBytes: 65_536,
    });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("compacts before it prunes, and rejects out-of-range values", () => {
    for (const storage of [
      { compactAfterDays: 10, pruneAfterDays: 10 },
      { compactAfterDays: 30, pruneAfterDays: 10 },
      { pruneAfterDays: 5 },
    ]) {
      const result = Settings.safeParse({ storage });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["storage", "pruneAfterDays"]);
    }
    for (const days of [0, 3651, 1.5, "7"]) {
      expect(Settings.safeParse({ storage: { compactAfterDays: days } }).success).toBe(false);
      expect(Settings.safeParse({ storage: { pruneAfterDays: days } }).success).toBe(false);
    }
    for (const maxEventPayloadBytes of [4095, 16 * 1024 * 1024 + 1, "large"]) {
      expect(Settings.safeParse({ storage: { maxEventPayloadBytes } }).success).toBe(false);
    }
  });
});
