import { z } from "zod";
import {
  AutonomyLevel,
  Id,
  ModelSpeed,
  ProviderId,
  ReasoningEffort,
  Role,
  Timestamp,
} from "./common";
import { SharedSkillFile } from "./group-sharing";
import { ApprovalDecider, ApprovalDecision } from "./items";
import { ProjectHook } from "./project-config";

/**
 * What a provider can do (§7.1). The UI and orchestration read these flags and never branch
 * on the provider id (Principle 5).
 */
export const ProviderCapabilities = z.object({
  /** Sessions can be resumed from `resumeToken()`. */
  resume: z.boolean(),
  /** Input can be injected into a running turn. */
  steer: z.boolean(),
  interrupt: z.boolean(),
  /** Tool approvals can be routed to CodeDen. */
  approvals: z.boolean(),
  /** The agent can ask structured questions. */
  userQuestions: z.boolean(),
  /** Subagents surface as child threads. */
  subagents: z.boolean(),
  /** The conversation can be rolled back to an earlier turn. */
  rollback: z.boolean(),
  /**
   * A conversation can be forked, leaving the original untouched: the runner's `provider.fork`
   * copies it into a new one (a new resume token), and `SessionOptions.forkFrom` does the same
   * as a session opens.
   */
  fork: z.boolean(),
  /** Image attachments are accepted as input. */
  images: z.boolean(),
  planMode: z.boolean(),
  reasoningEffort: z.boolean(),
  /** Sessions can select one of the speeds listed by the model. */
  modelSpeed: z.boolean().optional(),
  /** MCP servers can be injected (required for CodeDen tools). */
  mcp: z.boolean(),
  skills: z.boolean(),
  /**
   * Where the provider finds a project's skills, relative to the working directory, one folder
   * per skill (`<dir>/<name>/SKILL.md`), such as `.claude/skills`. The runner writes a session's
   * `SessionOptions.sharedSkills` there. Absent or empty: shared skills can't be delivered.
   */
  skillDirs: z.array(z.string().min(1)).optional(),
  /**
   * An autonomy change reaches a running turn from its next tool call. When false (or absent),
   * a running turn keeps its autonomy and the change applies from the next turn.
   */
  liveAutonomy: z.boolean().optional(),
  /** A project's `pre_tool` hooks can block every one of the agent's tool calls before it runs. */
  preToolHooks: z.boolean().optional(),
  /**
   * The `read_only` permission level is enforced natively: no file edits, no writing shell
   * commands, no commits or pushes (§11.2). When false (or absent), sessions on this provider
   * cannot use `read_only`.
   */
  readOnly: z.boolean().optional(),
  /**
   * The provider's own apps list the conversations CodeDen starts as the user's history (Codex:
   * the Recents of the Codex apps). The adapter hides them as it goes, and the runner's
   * `provider.history.*` commands find and hide the ones already listed (`./provider-history`).
   * False or absent: the provider's apps don't list them, or CodeDen can't hide them.
   */
  vendorHistory: z.boolean().optional(),
  /**
   * The provider runs with no sign-in, API key or file from this machine, so a sandbox's runner
   * can host it (the Fake provider). Until provider credentials can be delivered into sandboxes
   * (`docs/remote-runners.md` §14), only such providers run in a `docker` project's sessions.
   * False or absent: it needs credentials.
   */
  credentialFree: z.boolean().optional(),
  /** Interactive CLI sign-in supported on a private Box for a user-started task. */
  boxLogin: z.literal("device").optional(),
  /** Delegated environment names recognised by this adapter on a dedicated runner. */
  runnerCredentials: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*(API_KEY|AUTH_TOKEN)$/)).optional(),
  /**
   * The conversation can be compacted on demand (`ProviderSession.compact`, the runner's
   * `session.compact`): the provider summarizes its history to free up context, as a turn of its
   * own. False or absent: only the provider's own automatic compaction runs.
   */
  compact: z.boolean().optional(),
  /**
   * The conversation can be rewound in place to an earlier turn: the provider copies the
   * conversation through that turn (`forkConversation` with `upTo`, its recorded `forkPoint`)
   * and the session resumes the copy, keeping the same CodeDen session. False or absent: the
   * conversation options of a rewind are disabled with this as the reason; rewinding the code
   * alone needs no provider support (CodeDen checkpoints). Only adapters that report fork
   * points on a root turn's end can set this honestly.
   */
  rewind: z.boolean().optional(),
  /**
   * On-demand compaction accepts a focus string (`ProviderSession.compact({ focus })`): the
   * provider summarizes the conversation keeping what the focus names. False or absent: a
   * guided summary falls back to whole-conversation compaction, labelled as such.
   */
  compactFocus: z.boolean().optional(),
  /**
   * The provider reports each MCP server's live state while the session runs (connected,
   * starting, failed, needs sign-in, disabled) as `session.updated.mcpServers`. False or absent:
   * only the configured servers are known (What's loaded lists them from config, §12.4).
   */
  mcpStatus: z.boolean().optional(),
  /**
   * CodeDen's runner hosts the stdio MCP servers injected into this provider's sessions
   * (`SessionOptions.mcpServers`) and starts each one only on its first tool call, answering
   * `tools/list` from a cached listing when one exists (warmed by the MCP Test action or an
   * earlier run). The server then stays up until it idles out or the session ends. False or
   * absent: the provider starts its MCP servers itself, as soon as the session opens, and
   * CodeDen cannot defer them — never simulated.
   */
  mcpLazyStart: z.boolean().optional(),
  /**
   * Tool results that reach the model through CodeDen's MCP host are capped entering context:
   * `MCP_TOOL_OUTPUT_BUDGET_CHARS` per text block and `MCP_TOOL_OUTPUT_TOTAL_CHARS` for the
   * whole serialized result (non-text content counts toward the total), with a visible
   * truncation notice naming the file that holds the full output (shown as an artifact in the
   * transcript). False or absent: results enter context in full, as the server returned them.
   */
  mcpOutputBudget: z.boolean().optional(),
  /**
   * The provider reports the hooks from the user's own settings that ran in a turn (event,
   * outcome, exit code, output) as `hook_run` items (§12.4). False or absent: hook runs stay out
   * of sight.
   */
  hookRuns: z.boolean().optional(),
  /**
   * `SessionOptions.systemPrompt` reaches the model when the session starts and again on every
   * resume, and stays in force after compaction, so notes such as the token saver (#602) hold for
   * the whole conversation. False or absent: it may reach only the first prompt, so sessions on
   * the provider get no token saver note.
   */
  systemPrompt: z.boolean().optional(),
  /**
   * The model list depends on the project: the provider reads config from the project's own
   * folder (OpenCode's `opencode.json` with custom providers), so a project's list comes from the
   * runner's `provider.models` with the project's folder, and sessions get the project's config
   * through `SessionOptions.projectDir`. False or absent: `ProviderInfo.models` holds everywhere.
   */
  projectModels: z.boolean().optional(),
  /**
   * Sessions can start without the user's hooks and plugins (`SessionOptions.cleanSession`). False
   * or absent: the provider ignores the option.
   */
  cleanSessions: z.boolean().optional(),
  /**
   * An idle session can release its resident process and resume the same conversation from its
   * resume token on the next send (`ProviderSession.suspend`, #99): the runner suspends it after
   * `SessionOptions.idleSuspendMs` idle, never during a turn, an open approval or question, a
   * running subagent or other background work. False or absent: the process stays for the
   * session's whole life, as resume alone still allows a restart to reopen it.
   */
  resumable: z.boolean().optional(),
  /**
   * How a benched model can be health-probed again without a real turn (#80):
   * - `one-shot`: a minimal tool-less request through the provider's utility model
   *   (`provider.oneShot`), which reaches the model's endpoint (OpenCode shares one server).
   * - `catalog`: no model request at all; the provider merely still lists the model and is
   *   detected installed and signed in. Weaker evidence, used only where that is all there is.
   * False or absent: CodeDen cannot honestly tell the model recovered, so it stays benched
   * (re-probed only as its cooldown grows) and no session switches back up to it on health.
   */
  healthProbe: z.enum(["one-shot", "catalog"]).optional(),
  /**
   * Background commands are available to sessions on this provider (#86): either the provider
   * moves a timed-out foreground shell command to the background itself instead of killing it
   * (OpenCode), or the session reaches CodeDen's `run_background` MCP tool and the runner owns
   * the process tree (§7.1). False or absent: neither — foreground commands stay the provider's
   * own (and die at its timeout), and the tool is hidden for its sessions.
   */
  backgroundShell: z.boolean().optional(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

/**
 * Whether a model may be trained on what is sent to it (#10). `unknown` is honest: no source
 * CodeDen trusts has stated a policy, so none is invented.
 */
export const ModelTraining = z.enum(["may-train", "no-train", "unknown"]);
export type ModelTraining = z.infer<typeof ModelTraining>;

/** Whether a model keeps what is sent to it (#10); `unknown` when unstated. */
export const ModelRetention = z.enum(["kept", "not-kept", "unknown"]);
export type ModelRetention = z.infer<typeof ModelRetention>;

/**
 * A model's data-use label (#10): training and retention, with the source that states them and
 * the date they were last checked (a `YYYY-MM-DD` string, null when no source is known). Every
 * field defaults to unknown/null, so a model with no catalogued policy still carries a label.
 */
export const ModelDataPolicy = z.object({
  training: ModelTraining.default("unknown"),
  retention: ModelRetention.default("unknown"),
  source: z.string().nullable().default(null),
  checkedAt: z.string().nullable().default(null),
});
export type ModelDataPolicy = z.infer<typeof ModelDataPolicy>;

/** The label of a model whose policy nobody has checked. */
export const UNKNOWN_MODEL_DATA_POLICY: ModelDataPolicy = {
  training: "unknown",
  retention: "unknown",
  source: null,
  checkedAt: null,
};

/** Whether `model` is known to may train on what it is sent (absent/unknown: not known to). */
export function modelMayTrain(model: Pick<ModelInfo, "dataPolicy"> | null | undefined): boolean {
  return model?.dataPolicy?.training === "may-train";
}

/** Why `model` cannot run right now (#61), or undefined when it is usable/unknown. */
export function modelUnavailable(
  model: Pick<ModelInfo, "unavailable"> | null | undefined,
): ModelInfo["unavailable"] {
  return model?.unavailable;
}

/**
 * Whether a project blocks models that may train (#10). Repository visibility is not stored, so
 * this fails closed: on by default, and absent (an older payload) counts as on. A public
 * project's owner turns it off in project settings.
 */
export function projectBlocksTraining(
  project: { blockTrainingModels?: boolean } | null | undefined,
): boolean {
  return project?.blockTrainingModels !== false;
}

/**
 * Whether a project's owner has explicitly opted in to open/free (may-train) models on it
 * (#81, "Allow open/free models on private projects"). This is the same setting as
 * {@link projectBlocksTraining}, read the other way: only an explicit `false` counts, so unset
 * (an older payload, a project nobody configured) stays off — the #10 fail-closed default.
 * Automatic paths (factory, failover/health promotion) read it through this gate.
 */
export function projectAllowsOpenModelsOnPrivate(
  project: { blockTrainingModels?: boolean } | null | undefined,
): boolean {
  return project?.blockTrainingModels === false;
}

/**
 * Whether `model` may run in `project` (#10/#81): a may-train model only where the project
 * blocks nothing (its owner explicitly allowed it); unknown/no-train always may. The pure
 * counterpart of the server's per-provider check, for callers that already hold the model
 * (the model picker).
 */
export function modelEligibleForProject(
  project: { blockTrainingModels?: boolean } | null | undefined,
  model: Pick<ModelInfo, "dataPolicy"> | null | undefined,
): boolean {
  return !projectBlocksTraining(project) || !modelMayTrain(model);
}

/** A model a provider offers. */
export const ModelInfo = z.object({
  id: z.string(),
  /**
   * The concrete model id this entry runs today, when the provider reports it and it differs
   * from `id` (an alias such as `opus` → `claude-opus-5-5`). Lets a stored full id match the
   * alias entry that covers it.
   */
  resolvedId: z.string().optional(),
  label: z.string(),
  description: z.string().optional(),
  efforts: z.array(ReasoningEffort).default([]),
  /** Explicit tiers, including standard. Missing when the model has no speed control. */
  speeds: z.array(z.object({ id: ModelSpeed, description: z.string().optional() })).optional(),
  defaultEffort: ReasoningEffort.optional(),
  isDefault: z.boolean().optional(),
  contextWindow: z.int().positive().optional(),
  /**
   * Whether the provider reports this model free (`true`), paid (`false`), or says nothing
   * (absent: unknown). Only `true` may run under the owner's free-models-only directive
   * (`free-models.ts`); unknown is blocked, never assumed free.
   */
  free: z.boolean().optional(),
  /**
   * The model's data-use label (#10), prefaulted to unknown so every model carries one and
   * payloads from before it existed still parse.
   */
  dataPolicy: ModelDataPolicy.prefault(UNKNOWN_MODEL_DATA_POLICY),
  /** Turns this model can run at once now, where the provider knows (freecode: its open chats). */
  parallelTurns: z.number().int().nonnegative().optional(),
  /**
   * Why this model cannot run right now, when the provider knows: its sub-provider (the
   * `<providerID>/` prefix of an OpenCode model, #61) has no connected credential, env or
   * config entry. Absent: the model is usable (or its state is unknown). The picker marks
   * it unavailable and factory choice skips it, while other sub-providers' models run.
   */
  unavailable: z
    .object({
      /** Short reason, e.g. "openai is not connected in OpenCode". */
      reason: z.string(),
      /** The command that connects it, e.g. `opencode auth login`. */
      fixCommand: z.string().optional(),
    })
    .optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

/**
 * A provider's models for one project (`capabilities.projectModels`): its list with the
 * project's own config included, and why some of that config was left out (a file that isn't
 * valid JSON), in words for the user. Never holds the config itself, which may carry API keys.
 */
export const ProjectModels = z.object({
  models: z.array(ModelInfo),
  warnings: z.array(z.string()).default([]),
});
export type ProjectModels = z.infer<typeof ProjectModels>;

/** Static description of a provider adapter as loaded by a runner. */
export const ProviderInfo = z.object({
  id: ProviderId,
  displayName: z.string(),
  capabilities: ProviderCapabilities,
  models: z.array(ModelInfo).default([]),
  /**
   * False when the latest attempt to read the list didn't finish (or none has yet): `models` is
   * then the last good list or a placeholder, so a model missing from it is not known to be
   * gone. Absent from runners and adapters that don't track it, whose list is taken as it is.
   */
  modelsChecked: z.boolean().optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

/**
 * A copy of a tool that exists on disk but does not run, e.g. an npm shim whose package was
 * removed. Reported so the user can reinstall it or delete the leftover file (§14).
 */
export const BrokenExecutable = z.object({
  /** The file that was found, e.g. `C:\Users\x\AppData\Roaming\npm\claude.cmd`. */
  path: z.string(),
  /** What is wrong, as a phrase that follows the path: "points at a missing package". */
  reason: z.string(),
  /** The file a shim or link points at, when that is what is missing. */
  target: z.string().optional(),
});
export type BrokenExecutable = z.infer<typeof BrokenExecutable>;

/** A problem found while detecting a provider, with the one action that fixes it (§14). */
export const ProviderIssue = z.object({
  code: z.enum([
    "not_installed",
    /** Found on disk, but no copy runs (see `ProviderStatus.broken`). */
    "broken_install",
    "not_logged_in",
    "login_expiring",
    "version_unsupported",
    "detect_failed",
  ]),
  message: z.string(),
  fix: z
    .object({
      kind: z.enum(["install", "login", "upgrade"]),
      /** Command to run (in an embedded terminal), e.g. `claude auth login`. */
      command: z.string(),
    })
    .optional(),
  /**
   * For `version_unsupported`: the oldest version CodeDen runs at all. Set when sessions can't
   * open on the installed version, so the provider counts as unavailable; absent when the version
   * is only older than the one CodeDen was tested with and still runs.
   */
  minVersion: z.string().optional(),
});
export type ProviderIssue = z.infer<typeof ProviderIssue>;

/** Result of `ProviderAdapter.detect()`: installed? version? logged in? (§14). */
export const ProviderStatus = z.object({
  providerId: ProviderId,
  installed: z.boolean(),
  version: z.string().nullable(),
  executablePath: z.string().nullable(),
  /** `null` when login state could not be determined. */
  loggedIn: z.boolean().nullable(),
  authMethod: z.string().nullable(),
  account: z.string().nullable(),
  loginExpiresAt: Timestamp.nullable(),
  /** False when the installed version is outside the adapter's tested range. */
  supported: z.boolean(),
  /**
   * Sub-providers with a usable credential, env entry or config entry (#61): for OpenCode
   * the provider ids (`anthropic`, `openai`, …) its models run under. Absent or empty when
   * the provider has no sub-providers or none is connected. Models under other
   * sub-providers cannot run.
   */
  connectedSubProviders: z.array(z.string()).optional(),
  /**
   * Opaque fingerprint of the current signed-in credential(s) (#63), never a secret (ids
   * hashed, or a provider token that rotates on sign-in). Changes when the user signs in
   * again for the same integration even when method/account/expiry look the same, so the
   * server can end a sign-in back-off on a fresh detection.
   */
  loginFingerprint: z.string().optional(),
  issues: z.array(ProviderIssue).default([]),
  /** True when a check timed out: the result says "could not check", nothing about the tool. */
  incomplete: z.boolean().optional(),
  /** Copies that were found but do not run, skipped in favour of a working one (if any). */
  broken: z.array(BrokenExecutable).optional(),
  checkedAt: Timestamp,
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;

/** An MCP server handed to a provider session (CodeDen's local proxy, user servers). */
export const McpServerConfig = z.discriminatedUnion("transport", [
  z.object({
    transport: z.literal("http"),
    name: z.string(),
    url: z.url(),
    headers: z.record(z.string(), z.string()).optional(),
    /** Max seconds one tool call may take (long-running tools such as `ask_user`). */
    toolTimeoutSec: z.int().positive().max(86_400).optional(),
    /** Tools of this server run without approval prompts (CodeDen's own tools). */
    trusted: z.boolean().optional(),
  }),
  z.object({
    transport: z.literal("stdio"),
    name: z.string(),
    command: z.string(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).optional(),
  }),
]);
export type McpServerConfig = z.infer<typeof McpServerConfig>;

/**
 * CodeDen's own credential files, relative to its data directory (§15): the install token the
 * local API accepts, the runner lock holding the runner's bearer token, and the remote access
 * store (password hash and device sessions). An agent that read the tokens could drive CodeDen
 * itself, so agents never read or write these without the user, at any level (§11.2).
 */
export const CODEDEN_CREDENTIAL_FILES = [
  "install-token",
  "runner/runner.json",
  "remote-access.json",
] as const;

/**
 * Marks the copy CodeDen keeps of a data-folder file it could not read before resetting it to
 * defaults: `<file>.invalid-<timestamp>`, next to the file. A copy of a credential file holds the
 * same secrets, so `<credential file>.invalid-*` is guarded like the file itself (§11.2).
 */
export const INVALID_COPY_SUFFIX = ".invalid-";

/**
 * Where the runner keeps each session's private MCP config, relative to CodeDen's data directory
 * (§15): one owner-only folder per session (`<dir>/session-<id>-<random>/`) with its MCP servers,
 * bearer token included, for providers that read them from a file instead of a command line
 * (Claude Code's `--mcp-config <file>`). Removed when the session ends. Another session's token
 * would let an agent call CodeDen as that session's role, so everything in this folder is guarded
 * like `CODEDEN_CREDENTIAL_FILES` (§11.2).
 */
export const CODEDEN_MCP_CONFIG_DIR = "runner/mcp";

/** Options for `ProviderAdapter.openSession`. */
export const SessionOptions = z.object({
  /** CodeDen session id. */
  sessionId: Id,
  role: Role,
  /** Working directory (worktree, repo root, or the orchestrator folder). */
  cwd: z.string().min(1),
  /**
   * The project's own folder (its main checkout), when the session belongs to a project and
   * runs on the server's disk. A provider with `capabilities.projectModels` reads the project's
   * config there that the worktree lacks (git doesn't track it), only from fixed file names.
   */
  projectDir: z.string().min(1).optional(),
  model: z.string().optional(),
  effort: ReasoningEffort.optional(),
  /** Explicit speed on a model that offers speed selection. */
  speed: ModelSpeed.optional(),
  autonomy: AutonomyLevel,
  /** Extra system prompt appended to the provider's own. */
  systemPrompt: z.string().optional(),
  /** Provider session/thread id from a previous `resumeToken()`. */
  resumeToken: z.string().optional(),
  /**
   * Provider session/thread id of a conversation to fork as the session opens
   * (`capabilities.fork`): the provider copies it and the session resumes the copy, whose id
   * `resumeToken()` returns at once; the original is untouched. Ignored when `resumeToken` is
   * set, which wins. CodeDen's own forks copy the conversation earlier, in the fork request
   * (`provider.fork`), and so arrive with a `resumeToken`.
   */
  forkFrom: z.string().min(1).optional(),
  mcpServers: z.array(McpServerConfig).default([]),
  /** The project's `pre_tool` hooks, as its own folder had them when the agent started. */
  preToolHooks: z.array(ProjectHook).optional(),
  /**
   * Skills the session gets besides the project's own: its project groups' (see
   * `ProjectGroup.sharing`). Before the provider opens, the runner writes each one into the
   * provider's `capabilities.skillDirs` in `cwd`, skipping a name the workspace already has a
   * skill for (the project's wins), and removes the copies it wrote earlier that are no longer
   * listed.
   */
  sharedSkills: z.array(SharedSkillFile).max(50).optional(),
  /**
   * The programs the provider starts as MCP servers from its own config, as far as CodeDen reads
   * it. They belong to the agent, so the runner ends them with it (docs/DESIGN.md §9, *Stopping an
   * agent*). Their arguments can hold secrets: never log or store them.
   */
  toolServers: z
    .array(z.object({ command: z.string().min(1), args: z.array(z.string()).default([]) }))
    .optional(),
  /** Extra env vars for the agent process (CodeDen secrets are never included). */
  env: z.record(z.string(), z.string()).optional(),
  /**
   * False: the runner leaves `CI` out of the agent's environment instead of adding `CI=true`
   * (the session's project turned it off, `Project.agentCiEnv`, §4.2). Absent means true.
   */
  ciEnv: z.boolean().optional(),
  /**
   * Start without the hooks in the provider's settings files and without its plugins (the
   * session's project turned on `Settings.cleanSessions`), where `capabilities.cleanSessions`.
   * Instruction files, permission rules and CodeDen's own permission checks stay in force.
   */
  cleanSession: z.boolean().optional(),
  /**
   * How long this session may sit idle (no turn running) before the runner suspends its process
   * (#99, `capabilities.resumable`): `ProviderSession.suspend` releases it and the next send
   * resumes the same conversation. 0 suspends never (exempt roles, the setting off). Absent: the
   * runner's own default applies.
   */
  idleSuspendMs: z.int().nonnegative().optional(),
  /** Extra directories the agent may read/write. */
  additionalDirectories: z.array(z.string()).default([]),
  /**
   * The branch this session owns: the branch of its own worktree, never the base branch. Under
   * Auto the agent may force-push it with a lease (`git push --force-with-lease`) without an
   * approval, for example after a rebase (§11.2).
   */
  ownBranch: z.string().min(1).optional(),
  /**
   * The project's own GitHub repository, `owner/repo` (the one its `origin` is, which the
   * project was detected from). Full's allow rule runs the `gh` writes that only change its
   * issue and pull request pages (create, comment, edit, review, ready) without asking; every
   * other repository, and every other gh write, keeps asking (§11.2).
   */
  ownRepo: z.string().min(1).optional(),
  /**
   * The project's default branch (its protected branch, usually `main`): a lease force-push
   * never runs on it without asking, whatever the level below Unrestricted (§11.2).
   */
  defaultBranch: z.string().min(1).optional(),
  /** Start in plan mode where supported. */
  planMode: z.boolean().default(false),
  /**
   * No writes to the workspace (orchestrator and PMs, §11.2): file edits and writing commands
   * are denied natively (Claude permission policy, Codex read-only sandbox).
   */
  readOnly: z.boolean().optional(),
  /**
   * CodeDen's data directory (§6). Touching its credential files (`CODEDEN_CREDENTIAL_FILES`)
   * asks at every level and is refused for read-only sessions (§11.2, §15); `$CODEDEN_HOME` in
   * the agent's commands resolves to it.
   */
  codedenHome: z.string().min(1).optional(),
  /**
   * Every folder new and existing session workspaces may live in (#172): the
   * legacy `<home>/wt` plus the configured workspaces folder when different.
   * Sibling-workspace allowance (#50, #94) applies under each root exactly as
   * under `<home>/wt`. Omitted for runners that do not share the server's disk.
   */
  codedenWorktreeRoots: z.array(z.string().min(1)).optional(),
  /**
   * The session's own artifacts folder in CodeDen's home (`<home>/artifacts/<session id>`, §6):
   * its screenshots and pasted images. Reading there runs freely, as in its own worktree; writing,
   * deleting, and anything else in the home still ask at every level (§11.2).
   */
  artifactsDir: z.string().min(1).optional(),
  /**
   * The person allowed agent CLIs to use a repository's own agent config
   * (`Settings.providers.repositoryAgentConfig`). Absent: a provider that would read such config
   * from the workspace refuses to start in one that has it, and says how to allow it.
   */
  allowRepositoryAgentConfig: z.boolean().optional(),
  /**
   * True when the session's model is known to may train on what it is sent (#10, #94): the
   * session then gets no sibling-worktree allowance under CodeDen's home (`<home>/wt/...`
   * reads and ordinary work there ask at every level), because the classifier cannot tell a
   * sibling project's training block from its worktree folder. Its own workspace and
   * artifacts are unaffected. Omitted unless the model is known to may train. A live model
   * switch refreshes it (`session.configure`'s `modelMayTrain`), so the policy never gates
   * on the label the session opened with (#94 review).
   */
  modelMayTrain: z.boolean().optional(),
});
export type SessionOptions = z.infer<typeof SessionOptions>;
export type SessionOptionsInit = z.input<typeof SessionOptions>;

/** Response to an `approval_request` or `user_question` item (`ProviderSession.respond`). */
export const RuntimeResponse = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    decision: ApprovalDecision,
    /** Optional note passed to the agent (e.g. why it was denied). */
    message: z.string().optional(),
    /** Who decided; default the user. CodeDen's own decisions are recorded as `policy`. */
    decidedBy: ApprovalDecider.optional(),
    /**
     * Who acted when it wasn't the user themselves: a remote agent token's label (#176).
     * Recorded in the inbox resolution and the audit trail; the agent never sees it.
     */
    actor: z.string().min(1).max(100).optional(),
  }),
  z.object({
    kind: z.literal("answer"),
    /** Selected option labels and/or free text, keyed by question id. */
    answers: z.record(z.string(), z.array(z.string())),
    /** The token label that answered, for a remote agent (#176); recorded like an approval's. */
    actor: z.string().min(1).max(100).optional(),
  }),
  /** Withdraw the request (session stopping, request superseded). */
  z.object({ kind: z.literal("cancel") }),
]);
export type RuntimeResponse = z.infer<typeof RuntimeResponse>;
