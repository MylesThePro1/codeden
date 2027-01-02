import { z } from "zod";
import { AcpAgentSettings } from "./acp-agents";
import {
  AutonomyLevel,
  ModelRef,
  ModelSpeed,
  ProviderId,
  QuietHours,
  ReasoningEffort,
  Role,
} from "./common";
import { DenSettings } from "./den";
import { IncomeGoal } from "./income-goal";
import {
  DEFAULT_ATTACHMENT_LIMIT_MB,
  DEFAULT_ATTACHMENT_TOTAL_LIMIT_MB,
  MAX_ATTACHMENT_LIMIT_MB,
  MAX_ATTACHMENT_TOTAL_LIMIT_MB,
} from "./input";
import { MemoryFlushSettings } from "./memory";
import { TaskRoutingSettings } from "./model-providers";
import { RouterConfig } from "./routers";
import { SavedTranscriptSearches } from "./search";
import { AppearanceSettings } from "./theme";
import { TokenSaverSettings } from "./token-saver";
import { UpdateMode } from "./updates";
import { DictationEngine, KokoroModelId, WhisperModelId } from "./voice-api";
import { InstallCacheConfig } from "./workspaces";

/** `auto` lets CodeDen pick the first ready provider (Claude, then Codex, then OpenCode). */
export const ProviderChoice = z.union([z.literal("auto"), ProviderId]);
export type ProviderChoice = z.infer<typeof ProviderChoice>;

/** Image engine choice (§12.5): `auto` picks Codex when logged in, `none` hides the tool. */
export const ImageEngineSetting = z.enum(["auto", "codex", "gemini", "openai", "none"]);
export type ImageEngineSetting = z.infer<typeof ImageEngineSetting>;

/**
 * What read-aloud speaks when a turn finishes (§11.3):
 * - `summary`: a spoken TL;DR of at most two short sentences from the utility model (§7.4),
 *   or the message's first sentence or two when the model can't produce one.
 * - `full`: the whole final message with code and markdown removed, no model call, capped at
 *   `READ_ALOUD_FULL_MAX_CHARS`.
 */
export const ReadAloudContent = z.enum(["summary", "full"]);
export type ReadAloudContent = z.infer<typeof ReadAloudContent>;

/** Hard cap on a spoken TL;DR, the model's output included (about 15 seconds of speech). */
export const READ_ALOUD_SUMMARY_MAX_CHARS = 220;
/** Safety cap on `full` read-aloud (roughly five minutes of speech). */
export const READ_ALOUD_FULL_MAX_CHARS = 5_000;
/** Speech rates offered for reading a message aloud on demand (§11.3). */
export const MANUAL_READ_ALOUD_MIN_RATE = 0.75;
export const MANUAL_READ_ALOUD_MAX_RATE = 2;

/**
 * Cut already-plain text to whole sentences within `maxChars`: as many leading sentences as fit,
 * or the first one cut at a word boundary with an ellipsis when even that is too long.
 */
export function speechExcerpt(plain: string, maxChars: number, maxSentences = Infinity): string {
  const text = plain.replace(/\s+/g, " ").trim();
  const sentences = text.split(/(?<=[.!?])\s+/);
  let out = "";
  for (const [i, sentence] of sentences.entries()) {
    if (i >= maxSentences) break;
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > maxChars) break;
    out = next;
  }
  if (out) return out;
  const cut = text.slice(0, Math.max(0, maxChars - 3));
  const space = cut.lastIndexOf(" ");
  return `${(space > maxChars / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:-]+$/, "")}...`;
}

/** Per-project image generation override; unset fields fall back to the global settings. */
export const ImageGenerationOverride = z.object({
  engine: ImageEngineSetting.optional(),
  defaultSize: z.string().optional(),
  quality: z.enum(["auto", "low", "medium", "high"]).optional(),
  /** Images per day for this project (counted on its own, inside the global cap). */
  dailyCap: z.int().nonnegative().optional(),
});
export type ImageGenerationOverride = z.infer<typeof ImageGenerationOverride>;

/**
 * One model in a role's ordered list (`RoleDefaults.models`): the provider's model id and the
 * reasoning effort to run it at. Null effort: the highest level the model supports.
 */
export const RoleModel = z.object({
  provider: ProviderId,
  model: z.string().min(1),
  effort: ReasoningEffort.nullable().default(null),
});
export type RoleModel = z.infer<typeof RoleModel>;

/** Default provider/model/effort for one role. */
export const RoleDefaults = z.object({
  provider: ProviderChoice.default("auto"),
  model: z.string().nullable().default(null),
  effort: ReasoningEffort.nullable().default(null),
  /** Optional speed on the selected provider and model. */
  speed: ModelSpeed.nullable().optional(),
  /**
   * The ordered models this role may run on, after the default above (Settings → Providers):
   * when the current one is at its usage limit or unavailable, the role moves to the next and
   * keeps its branch, history and task. Empty: only the default, then the provider's other
   * models. A model the provider no longer lists is skipped.
   */
  models: z.array(RoleModel).default([]),
});
export type RoleDefaults = z.infer<typeof RoleDefaults>;

/** Role model lists overridden for one project (`Settings.providers.projectModels`). */
export const ProjectRoleModels = z
  .object({
    orchestrator: z.array(RoleModel).default([]),
    pm: z.array(RoleModel).default([]),
    agent: z.array(RoleModel).default([]),
  })
  .prefault({});
export type ProjectRoleModels = z.infer<typeof ProjectRoleModels>;

/**
 * A model id the user added for a provider that doesn't list it (a new model, or one only
 * exposed through the provider's own config). The id is sent to the provider unchanged.
 */
export const CustomModel = z.object({
  id: z.string().trim().min(1).max(200),
  /** Shown instead of the id in the picker. */
  label: z.string().trim().min(1).max(100).optional(),
});
export type CustomModel = z.infer<typeof CustomModel>;

/** A provider's custom models: ids are unique. */
const CustomModelList = z
  .array(CustomModel)
  .refine((list) => new Set(list.map((m) => m.id)).size === list.length, {
    message: "Custom model ids must be unique",
  });

/** The most turns `Settings.sessions.maxActiveTurns` takes as a number. */
export const ACTIVE_TURNS_MAX = 64;
/** The most build lanes `Settings.limits.buildLanes` takes as a number. */
export const BUILD_LANES_MAX = 64;

/**
 * The languages the web UI can be shown in. `en` is the base language and the fallback for
 * every string a translation doesn't cover yet; `pt-BR` is the first extra language, whose
 * catalog the web app loads on demand.
 */
export const UiLanguage = z.enum(["en", "pt-BR"]);
export type UiLanguage = z.infer<typeof UiLanguage>;

/**
 * User settings persisted in `<home>/settings.json` (non-secret; API keys live in the OS
 * keychain). Every field has a default, so `Settings.parse({})` yields a complete object and
 * older files keep working as fields are added.
 */
export const Settings = z.object({
  schemaVersion: z.literal(1).default(1),
  /** Light/dark mode, the theme of each mode, custom themes (see `theme.ts`) and the language. */
  appearance: AppearanceSettings.extend({
    /**
     * The web UI's language. The web app uses the browser's language as its initial
     * default only; once the user picks one, this saved value wins.
     */
    language: UiLanguage.default("en"),
  }).prefault({}),
  /** Default autonomy level (§11.2), overridable per project and session. */
  autonomy: z
    .object({
      default: AutonomyLevel.default("auto"),
    })
    .prefault({}),
  /**
   * Gitea/Forgejo instances whose remotes count as forge projects (§9), besides the public
   * instances CodeDen knows (`gitea.com`, `codeberg.org`). Entries are URL authorities:
   * `git.example.com`, or `git.example.com:3000` for a non-default port.
   */
  gitea: z
    .object({
      hosts: z.array(z.string().trim().min(1)).default([]),
    })
    .prefault({}),
  providers: z
    .object({
      orchestrator: RoleDefaults.prefault({}),
      pm: RoleDefaults.prefault({}),
      agent: RoleDefaults.prefault({}),
      /**
       * "Switch provider automatically when a limit is hit" (§8.1): when the orchestrator's or a
       * PM's turn fails because its provider reached its usage limit, the role moves to another
       * ready provider by itself, and back once the limit has reset. Off: the turn fails as any
       * other. Agent sessions aren't moved; they wait for the reset (`sessions.autoRetry`).
       */
      autoSwitchOnLimit: z.boolean().default(true),
      /**
       * Automatic model health checks (#80): a model that failed (usage limit or unavailable
       * endpoint) is benched, probed cheaply once its cooldown expires, and a working higher
       * model in the role's ordered list takes the session back at a turn boundary, after a
       * minimum dwell on the current model. Off: no probing and no switching back up this way
       * (the down-switch above still applies, and a role still returns once a usage limit
       * resets). Health never overrides the data policy, per-model limits or read-only gates.
       */
      autoHealthSwitch: z.boolean().default(true),
      /**
       * Providers the user turned off in Settings → Providers. CodeDen leaves them out of new
       * work: the pickers, Auto, the factory, role fallbacks and the utility model never choose
       * them, and starting a session on one is refused. Sessions already on one keep working.
       *
       * Antigravity CLI starts off: it reads a repository's own agent config, so a person turns
       * it on once they mean to use it (Settings → Providers, or removing it from this list).
       */
      disabled: z.array(ProviderId).default(["antigravity", "capy"]),
      /**
       * Services inside a provider the user turned off in Settings → Free agents, as
       * `<provider>/<service>` (`pi/freepi`, `opencode/opencode-go`): the models whose id starts
       * with `<service>/`. Like `disabled`, new work never lands on them.
       */
      servicesOff: z.array(z.string().regex(/^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/)).default([]),
      /**
       * Providers CodeDen may send messages in by itself although their public terms want a
       * person to (Freebuff). Only for users the provider gave permission to, so it starts empty.
       */
      automaticSend: z.array(ProviderId).default([]),
      /**
       * Paid OpenCode Go models the owner approved for use inside the subscription's own usage
       * allowance (never pay-as-you-go). Empty by default: only free models may run. Entries are
       * model ids such as `opencode-go/<model>`.
       */
      approvedPaidModels: z.array(z.string().min(1)).default([]),
      /**
       * Whether an agent CLI may use a repository's own agent config (`.agents/settings.json`,
       * `.agents/hooks.json`, `.agents/mcp_config.json`): those can change its permissions, run
       * hooks and start MCP servers, and anyone who can commit to the repository chooses them.
       * Off: a session doesn't start in a workspace that has one, and the message names the
       * files and how to allow it. On: the agent CLI reads them as it would.
       */
      repositoryAgentConfig: z.boolean().default(false),
      /** The Models.dev catalog used to suggest models for a provider. */
      catalog: z
        .object({
          url: z.url().default("https://models.dev/api.json"),
          /** How old the cached catalog may be before it is labelled stale (refreshed on request). */
          ttlHours: z.int().min(1).max(720).default(24),
        })
        .prefault({}),
      /**
       * Routing by task complexity (design shape): rules that name a full model for a kind of
       * task. Nothing routes yet; when it does, it must use an existing rail with bounded cost.
       */
      taskRouting: TaskRoutingSettings,
      /**
       * ACP agents the user registered (Settings → Providers): each one appears as a provider
       * driven by CodeDen's generic ACP client. Only command lines and env var names are here;
       * their values live in the OS keychain (`AcpAgentSetting`).
       */
      acpAgents: AcpAgentSettings.default([]),
      /**
       * A project's own ordered model lists, by project id: they replace the role's list for
       * that project's sessions (the orchestrator has none: it belongs to no project).
       */
      projectModels: z.record(z.string(), ProjectRoleModels).default({}),
      /**
       * Routers the user added (FreeLLMAPI, 9Router, LiteLLM…): OpenAI-compatible endpoints
       * offered through OpenCode as custom providers, so their models appear as
       * `<router>/<model>` ids. Non-secret: each API key lives in the OS keychain
       * (`router.<id>.apiKey`). The last model list is kept here while a router is unreachable.
       */
      routers: z.array(RouterConfig).default([]),
    })
    .prefault({}),
  /** Small, cheap model for side jobs (§7.4). */
  utilityModel: z
    .object({
      provider: ProviderChoice.default("auto"),
      model: z.string().nullable().default(null),
      /** Optional tier for the specified utility model. */
      speed: ModelSpeed.nullable().optional(),
      jobs: z
        .object({
          followups: z.boolean().default(true),
          /**
           * @deprecated Superseded by `voice.readAloud.content` (§11.3) and no longer read. Kept
           * so settings files written before it was replaced still load.
           */
          readAloudSummary: z.boolean().default(true),
          sessionTitles: z.boolean().default(true),
          noticeSummaries: z.boolean().default(true),
          /**
           * The "where it got to" summary in a handoff's brief (§9). Off, or without an answer,
           * the brief quotes the source's last reply instead.
           */
          handoffSummaries: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  /** The model picker (§13). */
  models: z
    .object({
      /**
       * Starred models, listed in this order in the picker's Favourites section. Entries whose
       * model a provider no longer lists are kept (it may come back) but not shown.
       */
      favorites: z.array(ModelRef).default([]),
      /**
       * Model ids left out of the picker, by provider id. A hidden model that is still chosen
       * somewhere (a session, a default, an automation) keeps showing there.
       */
      hidden: z.record(ProviderId, z.array(z.string().min(1))).default({}),
      /**
       * Model ids added by the user, by provider id, merged into the picker after the models
       * the provider lists (a listed id wins). Their effort levels are those of the provider's
       * default model, or none when the provider has no effort levels.
       */
      custom: z.record(ProviderId, CustomModelList).default({}),
    })
    .prefault({}),
  /** Follow-up prompt chips (§7.5). */
  followups: z
    .object({
      enabled: z.boolean().default(true),
      /** Send immediately on click instead of filling the composer. */
      sendOnClick: z.boolean().default(false),
    })
    .prefault({}),
  /** Voice (§11.3). */
  voice: z
    .object({
      dictation: z
        .object({
          engine: DictationEngine.default("browser"),
          pushToTalkShortcut: z.string().nullable().default(null),
          /**
           * BCP 47 tag such as `en-US`; null is auto (the browser engine follows the browser
           * language, the server engines detect it). English-only Whisper models ignore it.
           */
          language: z.string().nullable().default(null),
          /** Local Whisper: which downloaded model transcribes (§11.3). */
          local: z
            .object({
              model: WhisperModelId.default("base.en"),
            })
            .prefault({}),
        })
        .prefault({}),
      readAloud: z
        .object({
          enabled: z.boolean().default(false),
          /**
           * `browser`: the browser's speech voices; `local`: Kokoro running on the CodeDen
           * server's CPU (downloaded on demand, offline); `elevenlabs`: the cloud proxy.
           */
          engine: z.enum(["browser", "local", "elevenlabs"]).default("browser"),
          /** Browser or ElevenLabs voice id (Kokoro keeps its own in `local.voice`). */
          voice: z.string().nullable().default(null),
          /** Local Kokoro (§11.3): which downloaded model and voice read aloud. */
          local: z
            .object({
              model: KokoroModelId.default("kokoro-v1.0"),
              voice: z.string().min(1).max(40).default("af_heart"),
              /**
               * Try the graphics card's execution provider for Kokoro (CUDA on Windows and
               * Linux, CoreML on macOS). The runtime CodeDen ships is CPU-only, so this falls
               * back to the CPU; a GPU-enabled sherpa-onnx runtime is the user's own install
               * (docs/gpu.md). Off by default: never required.
               */
              gpu: z.boolean().default(false),
            })
            .prefault({}),
          /** What gets read when a turn finishes (§11.3); see `ReadAloudContent`. */
          content: ReadAloudContent.default("summary"),
          /**
           * Start each message with who it's from ("Orchestrator", "<project> project manager",
           * "<project>, <session title>"), built from the session, never by a model.
           */
          announceSpeaker: z.boolean().default(true),
          onlyWhenUnfocused: z.boolean().default(false),
          quietHours: QuietHours.nullable().default(null),
        })
        .prefault({}),
      /**
       * Reading one assistant message aloud on demand, from its Read aloud action (§11.3).
       * Independent of `readAloud.enabled`: it always speaks the whole message (chunked, never
       * capped or summarised) with local Kokoro or a verified on-device browser voice, never a cloud engine.
       */
      manualReadAloud: z
        .object({
          enabled: z.boolean().default(true),
          /** Speech rate, 1 is normal speed. */
          rate: z
            .number()
            .min(MANUAL_READ_ALOUD_MIN_RATE)
            .max(MANUAL_READ_ALOUD_MAX_RATE)
            .default(1),
          /** Leave fenced code blocks out of what is read. */
          skipCode: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  /** Image generation for every agent (§12.5). */
  imageGeneration: z
    .object({
      /** `auto`: Codex when logged in, else the first engine with a key; `none` hides the tool. */
      engine: ImageEngineSetting.default("auto"),
      defaultSize: z.string().default("1024x1024"),
      quality: z.enum(["auto", "low", "medium", "high"]).default("auto"),
      /** Images per day across all projects (0 turns generation off). */
      dailyCap: z.int().nonnegative().default(50),
      /** Overrides by project id. */
      projects: z.record(z.string(), ImageGenerationOverride).default({}),
    })
    .prefault({}),
  notifications: z
    .object({
      toasts: z.boolean().default(true),
      browser: z.boolean().default(false),
      /** A short chime when an agent is blocked on the user (an approval or a question). */
      sound: z.boolean().default(true),
      /**
       * Which inbox categories (`InboxItem.notify`) raise a toast and a desktop notification.
       * Approvals and questions always do while `toasts` / `browser` is on; switched-off
       * categories still land in the inbox. The factory looks after its own activity, so that
       * category is off by default.
       */
      categories: z
        .object({
          needs_you: z.boolean().default(true),
          failure: z.boolean().default(true),
          factory: z.boolean().default(false),
          automation: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  /** Global factory controls (§10.1). */
  factory: z
    .object({
      /** Stops every project's factory loop and all factory sessions. */
      killSwitch: z.boolean().default(false),
      /**
       * Run the factory's app preview on this computer: after a factory merge the merged
       * default branch is fetched into a separate preview copy, and once a person reviews and
       * starts its launch commands the app runs locally. Off by default: a merge fetches
       * nothing for the preview and it can't be started or refreshed (stopping is always
       * allowed). Only the computer running CodeDen can change it.
       */
      appPreview: z.boolean().default(false),
      /**
       * Whether the factory's app preview also fast-forwards this computer's own checkout of
       * the default branch to the merged commit, when it is clean and on that branch. Off by
       * default: only the preview's own copy follows the merges. Only the computer running
       * CodeDen can change it.
       */
      checkoutFollows: z.boolean().default(false),
      /**
       * Who writes docs, who reviews and who scouts in factories that leave it on Automatic
       * (`FactoryTuning.docsBuilderProvider`, `reviewerProvider`, `scoutProvider`). `auto`: docs
       * and reviews by the builder's agent, a scout on the project's. Builders have the default of agent sessions (`providers.agent`).
       */
      docs: RoleDefaults.prefault({}),
      reviewer: RoleDefaults.prefault({}),
      scout: RoleDefaults.prefault({}),
    })
    .prefault({}),
  /** Policy v2 applies to existing installations as well as new work. */
  worktrees: z
    .object({
      policy: z.literal(2).default(2),
      cleanup: z.boolean().default(true),
      afterDays: z.int().min(1).max(365).default(1),
      mergedMinutes: z.int().min(0).max(1440).default(30),
      idleMinutes: z.int().min(1).max(1440).default(15),
      budgetGiB: z.number().min(1).max(100000).default(20),
      reserveGiB: z.number().min(0).max(100000).default(10),
      /**
       * Local worktrees kept, and sandbox runners retained per backend: the sweep releases
       * the oldest finished, clean worktrees beyond it (never unsaved work, pinned or in-use
       * ones), and a sandbox backend creates no more retained runners than this.
       */
      maxRetained: z.int().min(1).max(1000).default(12),
      maxRunners: z.int().min(1).max(100).default(4),
      monthlyUsd: z.number().nonnegative().default(0),
      hourlyUsd: z.number().nonnegative().default(0),
      remoteOnly: z.enum(["off", "docker", "upstash-box"]).default("off"),
      /** Explicit approval to back up and release clean, finished factory Boxes. */
      factoryBoxBackups: z.boolean().default(false),
      /** Only trusted projects explicitly selected here may reuse a Box. */
      personalBoxProjects: z.array(z.string().min(1).max(200)).max(500).default([]),
      /** Delegated factory Boxes are separate from personal subscriptions. */
      factoryBoxProjects: z.array(z.string().min(1).max(200)).max(500).default([]),
      /** Per project, provider and purpose. Global runner limits still apply. */
      poolSize: z.int().min(1).max(20).default(2),
      /** Allow interactive subscription approval on a private Box. */
      boxDeviceLogin: z.boolean().default(false),
      retireBranches: z.boolean().default(false),
      branchDays: z.int().min(1).max(3650).default(30),
      /**
       * Folder new session workspaces are created in (#172), typically a Dev
       * Drive on Windows. Null (default): `<home>/wt`. `CODEDEN_WORKTREES`
       * wins over this setting when set. Existing workspaces stay where they
       * are either way; both folders are managed until the old one is empty.
       */
      directory: z.string().min(1).max(4096).nullable().default(null),
      /**
       * Reuse the `node_modules` a previous worktree installed, keyed by the
       * lockfile, package manifests, pnpm version and platform. A matching
       * entry is copied (ReFS block clone, then hardlinks, then a plain copy)
       * and validated with `pnpm install --offline --frozen-lockfile` before
       * setup continues, so a stale entry never silently passes. Entries live
       * under each workspaces root and are evicted least-recently-used.
       */
      installCache: InstallCacheConfig.prefault({}),
    })
    .prefault({}),
  /** Machine-wide limits shared by every project (§8.4). */
  limits: z
    .object({
      /**
       * Heavy build runs at once across every project, or `auto`: from the machine's cores and
       * free memory. A project may still cap itself lower (`maxConcurrentBuilds`); this is the
       * machine's budget, and projects take turns in it. A safety valve, not a throughput
       * ceiling: Automatic is deliberately generous.
       */
      buildLanes: z.union([z.literal("auto"), z.int().min(1).max(BUILD_LANES_MAX)]).default("auto"),
      /**
       * Agent sessions working at once, across every project. One beyond it waits in the queue
       * and starts when a slot frees. The orchestrator and project managers don't count, so the
       * control layer is never locked out, and the factory's own per-project limit still
       * applies on top.
       */
      maxActiveSessions: z.int().min(1).max(100).default(4),
    })
    .prefault({}),
  /**
   * Agent sessions: how many run at once, and what CodeDen does by itself for the ones the user
   * started (work started by a PM, the orchestrator or an automation is followed up by the PM
   * instead).
   */
  sessions: z
    .object({
      /**
       * Tell the session that owns a pull request when its checks fail, a reviewer requests
       * changes or it gets merge conflicts (once per head commit, at most a few rounds per PR).
       */
      prFeedback: z.boolean().default(true),
      /**
       * Fix merge conflicts automatically when a merge is attempted: clicking Merge on a
       * conflicting pull request, or a merge GitHub refuses for conflicts, starts its one
       * merge-fix session (or rejoins the session already on its branch), which merges the
       * base branch, resolves the conflicts and pushes. Every dispatch starts an agent
       * session, which costs provider usage like any other turn. Off: the merge is attempted
       * as before and GitHub's refusal is shown; conflicts are resolved by hand. The
       * factory's own conflict repair is part of its merge checks and is unaffected.
       */
      autoMergeFix: z.boolean().default(true),
      /**
       * Continue an agent session by itself after a turn fails for a passing reason: an
       * overloaded API or dropped connection (after 20 s, 90 s and 5 min, then it gives up) or
       * a usage limit (a minute after it resets). Off: such a turn fails the session as before.
       */
      autoRetry: z.boolean().default(true),
      /**
       * The most agent turns running at once across every project and runner (#3), or `auto`:
       * as many as free memory and processor cores allow. The orchestrator and project
       * managers stay outside it. A turn that can't take a slot waits, oldest first, and says
       * why and its place in line.
       */
      maxActiveTurns: z
        .union([z.literal("auto"), z.int().min(1).max(ACTIVE_TURNS_MAX)])
        .default("auto"),
      /**
       * Minutes an idle provider session's process is kept before the runner suspends it (#99):
       * the process ends, the conversation resumes from its token on the next message. 0 turns
       * suspension off entirely. Applies to sessions as they open or resume.
       */
      providerIdleSuspendMinutes: z.int().min(0).max(1440).default(15),
      /**
       * Roles whose sessions are never suspended (#99): the orchestrator and PMs are the control
       * plane, so their processes stay resident by default.
       */
      providerIdleSuspendExemptRoles: z.array(Role).default(["orchestrator", "pm"]),
      /**
       * Free memory (MiB) the runner keeps in reserve on its own machine (#99): below it, idle
       * sessions are suspended longest-idle first, ahead of the minutes above. 0 turns the
       * memory-pressure trigger off. Pushed to runners on connect.
       */
      providerIdleSuspendMemoryReserveMiB: z.int().min(0).max(1048576).default(4096),
      /**
       * Compact a session by itself when its context grows too large (#90, §7.1 Compaction): the
       * compaction is an ordinary turn of its own, so its cost lands in the usage ledger like any
       * other. Both parts are off until the user sets them, so nothing changes for sessions whose
       * settings predate this.
       */
      autoCompact: z
        .object({
          /**
           * After a turn, compact when the context the provider last reported is at least this
           * share of its window (a percent, 1–100). Null (default): the provider's own
           * compaction, and CodeDen compacts only where it already did (a factory's scout rounds
           * keep their existing rule). Set: this share replaces that rule wherever CodeDen
           * decides when to compact.
           */
          thresholdPercent: z.int().min(1).max(100).nullable().default(null),
          /**
           * Also compact a session that has sat idle this long (minutes) — at or over the
           * threshold above, or at any reported size when no threshold is set. Null (default):
           * never compact an idle session by itself; an unused summary still costs tokens.
           */
          idleMinutes: z.int().min(1).max(1440).nullable().default(null),
          /**
           * A token cap per role, beside the share above: compact once the reported context
           * reaches whichever comes first. A share alone barely acts on a multi-million window,
           * where every turn would resend the whole conversation. Null for a role: the share only.
           */
          roleMaxTokens: z
            .object({
              orchestrator: z.int().min(8_000).nullable().default(null),
              pm: z.int().min(8_000).nullable().default(null),
              agent: z.int().min(8_000).nullable().default(null),
            })
            .prefault({}),
          /**
           * The cap for sessions in large-context mode (`Session.largeContext`), which replaces
           * both the share and the role's cap for them. Null: the share only.
           */
          largeContextMaxTokens: z.int().min(8_000).nullable().default(null),
          /**
           * The smallest context an idle compaction acts on, so a short conversation isn't
           * summarized for nothing. Null: idle compaction follows the limits above as before.
           */
          idleMinTokens: z.int().min(1_000).nullable().default(null),
        })
        .prefault({}),
    })
    .prefault({}),
  /**
   * Files and images attached to a message in the app. Each is uploaded on its own and streamed
   * to disk, so the limit bounds disk use, not memory. The agent gets the stored file's path: a
   * larger limit lets bigger files reach its tools, it doesn't widen the model's context.
   */
  attachments: z
    .object({
      /** Largest file, in MB (1024 × 1024 bytes), that one attachment may be. */
      maxFileMb: z.int().min(1).max(MAX_ATTACHMENT_LIMIT_MB).default(DEFAULT_ATTACHMENT_LIMIT_MB),
      /** Largest total of one message's attachments, in MB; 0 means no total limit. */
      maxTotalMb: z
        .int()
        .min(0)
        .max(MAX_ATTACHMENT_TOTAL_LIMIT_MB)
        .default(DEFAULT_ATTACHMENT_TOTAL_LIMIT_MB),
    })
    .prefault({}),
  /** The token saver note in agent system prompts (#602); see `TokenSaverSettings`. */
  tokenSaver: TokenSaverSettings.prefault({}),
  /**
   * "Clean agent sessions" by project id: true starts the project's sessions without the user's
   * hooks and plugins (`SessionOptions.cleanSession`). Absent means off. Applies to sessions
   * started or resumed after a change.
   */
  cleanSessions: z.record(z.string(), z.boolean()).default({}),
  /** The bundled workflow skills (plan, test first, debug, verify, review). */
  workflowSkills: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  /** The pre-compaction memory flush (#84); off until the owner turns it on. */
  memoryFlush: MemoryFlushSettings.prefault({}),
  /** Transcript search (§13): the searches the user saved to re-run. */
  search: z
    .object({
      saved: SavedTranscriptSearches.default([]),
    })
    .prefault({}),
  /** Master switch; individual automations are still off by default (§10). */
  automations: z
    .object({
      enabled: z.boolean().default(true),
    })
    .prefault({}),
  /**
   * Update checks and one-click self-update (§16). Settings saved before `mode` existed had
   * `check: false` to turn checks off; that reads as `mode: "off"`.
   */
  updates: z.preprocess(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      !("mode" in value) &&
      (value as { check?: unknown }).check === false
        ? { mode: "off" }
        : value,
    z
      .object({
        mode: UpdateMode.default("notify"),
      })
      .prefault({}),
  ),
  /** The desktop app (§17). Read by the desktop app only; `npx codeden` ignores it. */
  desktop: z
    .object({
      /** Start CodeDen (in the tray, window hidden) when you log in. */
      launchAtLogin: z.boolean().default(false),
      /** Closing the window keeps CodeDen running in the tray / menu bar; Quit really quits. */
      closeToTray: z.boolean().default(true),
      /** Keep the computer from sleeping while an agent is running. */
      keepAwake: z.boolean().default(true),
      /**
       * Show session browsers as native browser views in the app (§17 Phase 2) instead of the
       * screencast. Applies to browsers opened from then on; off falls back to the screencast.
       */
      nativeBrowser: z.boolean().default(true),
    })
    .prefault({}),
  /**
   * The Control page income goal (#37): the owner's target and the latest figure they pasted
   * from their source. Non-secret (amounts and a source name, never a credential), changed
   * only through the owner's HTTP endpoints; no agent tool reaches it.
   */
  incomeGoal: IncomeGoal.prefault({}),
  /** First-run setup (§14): set once the user finishes the detection checklist. */
  setup: z
    .object({
      completed: z.boolean().default(false),
      completedAt: z.iso.datetime().nullable().default(null),
    })
    .prefault({}),
  /** The Den (§13): which view opens first, its world, and whether it has been introduced. */
  den: DenSettings.prefault({}),
  /**
   * Database upkeep: the event log (`codeden.db`) keeps most of the database, and the events the
   * projections already hold (sessions, items, usage, the inbox) are history nothing reads back.
   * The background upkeep compacts their payloads first and deletes them later; see docs/storage.md.
   */
  storage: z
    .object({
      /** Run the upkeep in the background when the server starts and once a day after. */
      autoMaintain: z.boolean().default(true),
      /** Days after which a redundant event's payload is compacted (replaced by a stub). */
      compactAfterDays: z.int().min(1).max(3650).default(7),
      /** Days after which a compacted event is deleted from the log. */
      pruneAfterDays: z.int().min(1).max(3650).default(90),
      /** Also prune the chat events (item, turn, session snapshots) older than pruneAfterDays. Off: kept. */
      pruneChatHistory: z.boolean().default(false),
      /** Largest payload (bytes of JSON) one event row may store; larger payloads are bounded. */
      maxEventPayloadBytes: z
        .int()
        .min(4096)
        .max(16 * 1024 * 1024)
        .default(256 * 1024),
    })
    .superRefine((storage, ctx) => {
      if (storage.pruneAfterDays <= storage.compactAfterDays) {
        ctx.addIssue({
          code: "custom",
          path: ["pruneAfterDays"],
          message: "pruneAfterDays must be greater than compactAfterDays",
        });
      }
    })
    .prefault({}),
});
export type Settings = z.infer<typeof Settings>;
/** Settings as accepted on input: any subset, defaults fill the rest. */
export type SettingsInput = z.input<typeof Settings>;

/** Recursive partial used for `PATCH /api/settings`; validated by re-parsing the merged result. */
export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
export type SettingsPatch = DeepPartial<Settings>;

/** Default settings. */
export function defaultSettings(): Settings {
  return Settings.parse({});
}
