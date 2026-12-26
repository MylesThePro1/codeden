import {
  ACTIVE_TURNS_MAX,
  BUILD_LANES_MAX,
  MAX_ATTACHMENT_LIMIT_MB,
  MAX_ATTACHMENT_TOTAL_LIMIT_MB,
  type Role,
} from "@codeden/contracts";
import { NumberField } from "@/components/common/number-field";
import { PickerFooterChoice } from "@/components/composer/model-picker/footer";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { FinishAndPauseButton, KillSwitchButton } from "@/components/factory/kill-switch";
import { AUTONOMY, AUTONOMY_LEVELS, isUnrestricted } from "@/components/thread/autonomy";
import { useUnrestrictedConfirm } from "@/components/thread/unrestricted-confirm";
import { LANGUAGES, type Language, markLanguageChosen, useI18n, useT } from "@/lib/i18n";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { AgentEnvironmentSettings } from "./agent-environment";
import { CliUpdates } from "./cli-updates";
import { CustomModelSettings } from "./custom-models";
import { FactoryPreviewSettingsSection } from "./factory-preview";
import { FirstViewSettings } from "./first-view";
import { GroupSharingSettings } from "./group-sharing";
import { ModelDataPolicySettings } from "./model-data-policy";
import { ModelVisibilitySettings } from "./model-visibility";
import { ProviderHistorySettings } from "./provider-history";
import { RoleModelList } from "./role-model-list";
import { RouterSettings } from "./routers";
import { RowSwitch, Segmented, SettingRow, SettingsSection, useSettings } from "./settings-ui";
import { TokenSaverSettingsSection } from "./token-saver";
import { UpdateModeSetting } from "./update-mode";

export function GeneralSettings() {
  const t = useT();
  const { language, setLanguage } = useI18n();
  const { settings, update } = useSettings();
  const density = useLayoutStore((s) => s.density);
  const setDensity = useLayoutStore((s) => s.setDensity);
  const systemUsage = useLayoutStore((s) => s.systemUsageVisible);
  const setSystemUsage = useLayoutStore((s) => s.setSystemUsageVisible);
  return (
    <>
      <SettingsSection title={t("settings.appearance.title")}>
        <SettingRow
          label={t("settings.appearance.density")}
          help={t("settings.appearance.densityHelp")}
        >
          <Segmented<typeof density>
            value={density}
            onChange={setDensity}
            options={[
              { value: "comfortable", label: t("settings.appearance.comfortable") },
              { value: "compact", label: t("settings.appearance.compact") },
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.appearance.language")}
          help={t("settings.appearance.languageHelp")}
        >
          <Segmented<Language>
            value={language}
            onChange={(next) => {
              // A deliberate choice, even English, is no longer the browser's default.
              markLanguageChosen();
              setLanguage(next);
              update({ appearance: { language: next } });
            }}
            options={LANGUAGES.map((l) => ({ value: l.id, label: l.label }))}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.appearance.systemUsage")}
          help={t("settings.appearance.systemUsageHelp")}
        >
          <RowSwitch
            checked={systemUsage}
            aria-label={t("settings.appearance.showSystemUsage")}
            onCheckedChange={setSystemUsage}
          />
        </SettingRow>
      </SettingsSection>
      <FirstViewSettings />
      <SettingsSection
        title="Follow-up prompts"
        description="Suggested next prompts appear as chips when a turn completes."
      >
        <SettingRow label="Show follow-up chips">
          <RowSwitch
            checked={settings.followups.enabled}
            onCheckedChange={(v) => update({ followups: { enabled: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Send on click"
          help="Off: a click fills the composer so you can edit first."
        >
          <RowSwitch
            checked={settings.followups.sendOnClick}
            onCheckedChange={(v) => update({ followups: { sendOnClick: v } })}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title="Agent sessions"
        description="Keep agent sessions going on their own, and set what you can attach."
      >
        <SettingRow
          label="Turns at once"
          help="Across all projects. A turn beyond the limit waits its place in line."
          hint="Automatic follows free memory and processor cores: it keeps a reserve free and allows one turn per 512 MB of free memory, up to one per core. The orchestrator and project managers stay outside the limit. No project takes every slot while another project has a turn waiting."
        >
          <div className="flex items-center gap-2">
            <Segmented<"auto" | "limit">
              value={settings.sessions.maxActiveTurns === "auto" ? "auto" : "limit"}
              options={[
                { value: "auto", label: "Automatic" },
                { value: "limit", label: "Limit" },
              ]}
              onChange={(v) =>
                update({
                  sessions: {
                    maxActiveTurns:
                      v === "auto"
                        ? "auto"
                        : typeof settings.sessions.maxActiveTurns === "number"
                          ? settings.sessions.maxActiveTurns
                          : 4,
                  },
                })
              }
            />
            {settings.sessions.maxActiveTurns !== "auto" && (
              <NumberField
                aria-label="Most turns at once"
                min={1}
                max={ACTIVE_TURNS_MAX}
                value={settings.sessions.maxActiveTurns}
                onChange={(n) => update({ sessions: { maxActiveTurns: n } })}
                wrapperClassName="w-20"
                className="h-8 text-xs"
              />
            )}
          </div>
        </SettingRow>
        <SettingRow
          label="Build lanes"
          help="Heavy builds at once, across all projects. A run beyond the limit waits its turn."
          hint="The machine's budget for heavy build runs (Gradle, Kotlin, a whole test suite), in every project together: a project's own maxConcurrentBuilds still caps it lower. Automatic follows processor cores and free memory: one build per core but one, so the server, UI and OS keep a core, trimmed to one only when free memory is nearly gone. It is a safety valve, not a throughput ceiling, so it stays generous. Projects take turns, so none monopolises the machine. Waits show their place on the check card, and a run stops waiting when its session stops, gets a message or is archived."
        >
          <div className="flex items-center gap-2">
            <Segmented<"auto" | "limit">
              value={settings.limits.buildLanes === "auto" ? "auto" : "limit"}
              options={[
                { value: "auto", label: "Automatic" },
                { value: "limit", label: "Limit" },
              ]}
              onChange={(v) =>
                update({
                  limits: {
                    buildLanes:
                      v === "auto"
                        ? "auto"
                        : typeof settings.limits.buildLanes === "number"
                          ? settings.limits.buildLanes
                          : 4,
                  },
                })
              }
            />
            {settings.limits.buildLanes !== "auto" && (
              <NumberField
                aria-label="Most build lanes"
                min={1}
                max={BUILD_LANES_MAX}
                value={settings.limits.buildLanes}
                onChange={(n) => update({ limits: { buildLanes: n } })}
                wrapperClassName="w-20"
                className="h-8 text-xs"
              />
            )}
          </div>
        </SettingRow>
        <SettingRow
          label="Pass on pull request feedback"
          help="Tell the agent when its pull request fails checks, gets review comments or conflicts."
          hint="In sessions you start, tells the agent when its pull request's checks fail, a reviewer requests changes or it has merge conflicts. Once per commit, up to three times per pull request. The project manager follows up on work it started."
        >
          <RowSwitch
            checked={settings.sessions.prFeedback}
            onCheckedChange={(v) => update({ sessions: { prFeedback: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Fix merge conflicts from Merge"
          help="When a merge is attempted and GitHub reports conflicts, start a fixer session instead of failing."
          hint="Clicking Merge on a conflicting pull request (or a merge GitHub refuses for conflicts) starts its one fixer agent session, or rejoins the session already on its branch: it merges the base branch, resolves the conflicts, runs the checks and pushes. It never merges the pull request itself. Every dispatch starts an agent session, so it costs provider usage like any other turn. The factory's own conflict repair is part of its merge checks and is unaffected."
        >
          <Switch
            checked={settings.sessions.autoMergeFix}
            onCheckedChange={(v) => update({ sessions: { autoMergeFix: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Retry after passing failures"
          help="Carry on after an overloaded API, a dropped connection or a usage limit."
          hint="When a turn fails because the API was overloaded or the connection dropped, continue after 20 s, 90 s and 5 min; after a usage limit, continue once it resets. Applies to every agent session."
        >
          <RowSwitch
            checked={settings.sessions.autoRetry}
            onCheckedChange={(v) => update({ sessions: { autoRetry: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Agent sessions at once"
          help="Across all projects. More wait in the queue and start when one finishes."
          hint="The most agent sessions that may be working at once, in every project together, so a swarm of them never saturates the machine. A session beyond it waits in the queue, oldest first, and starts when one finishes. The orchestrator and project managers don't count, so they are never locked out. The factory's own Agents at once limit still applies per project on top."
        >
          <NumberField
            aria-label="Agent sessions at once"
            className="w-20"
            value={settings.limits.maxActiveSessions}
            min={1}
            max={100}
            onChange={(v) => update({ limits: { maxActiveSessions: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Attachment size limit"
          help={`Largest file or image you can attach to a message, in MB (up to ${MAX_ATTACHMENT_LIMIT_MB}). Files are stored for the agent to open with its tools; a bigger limit doesn't give the model a bigger context.`}
        >
          <NumberField
            min={1}
            max={MAX_ATTACHMENT_LIMIT_MB}
            aria-label="Attachment size limit in MB"
            value={settings.attachments.maxFileMb}
            onChange={(maxFileMb) => update({ attachments: { maxFileMb } })}
            wrapperClassName="w-24"
            className="h-8 text-xs"
          />
        </SettingRow>
        <SettingRow
          label="Attachments per message"
          help={`Total size of one message's attachments, in MB (up to ${MAX_ATTACHMENT_TOTAL_LIMIT_MB}); zero means no total limit.`}
        >
          <NumberField
            min={0}
            max={MAX_ATTACHMENT_TOTAL_LIMIT_MB}
            aria-label="Total attachment limit per message in MB"
            value={settings.attachments.maxTotalMb}
            onChange={(maxTotalMb) => update({ attachments: { maxTotalMb } })}
            wrapperClassName="w-24"
            className="h-8 text-xs"
          />
        </SettingRow>
        <SettingRow
          label="Suspend idle sessions after (minutes)"
          help="Frees the memory of idle sessions; zero keeps every process."
          hint="After this long with no turn running, a session's agent process ends and resumes from its conversation on your next message. Never during a turn, an approval, a question or background work. The orchestrator and project managers are exempt. Applies as sessions open or resume."
        >
          <NumberField
            aria-label="Suspend idle sessions after (minutes)"
            min={0}
            max={1440}
            value={settings.sessions.providerIdleSuspendMinutes}
            onChange={(n) => update({ sessions: { providerIdleSuspendMinutes: n } })}
            wrapperClassName="w-24"
            className="h-8 text-xs"
          />
        </SettingRow>
        <SettingRow
          label="Attachment size limit"
          help={`Largest file or image you can attach to a message, in MB (up to ${MAX_ATTACHMENT_LIMIT_MB}). Files are stored for the agent to open with its tools; a bigger limit doesn't give the model a bigger context.`}
        >
          <NumberField
            min={1}
            max={MAX_ATTACHMENT_LIMIT_MB}
            aria-label="Attachment size limit in MB"
            value={settings.attachments.maxFileMb}
            onChange={(maxFileMb) => update({ attachments: { maxFileMb } })}
            wrapperClassName="w-24"
            className="h-8 text-xs"
          />
        </SettingRow>
        <SettingRow
          label="Idle suspension memory reserve (MiB)"
          help="Below this free memory, idle sessions suspend oldest first; zero turns that off."
          hint="When the computer's free memory falls below this reserve, idle sessions are suspended longest-idle first, ahead of the minutes above. Pushed to runners when they connect."
        >
          <NumberField
            aria-label="Idle suspension memory reserve (MiB)"
            min={0}
            max={1048576}
            value={settings.sessions.providerIdleSuspendMemoryReserveMiB}
            onChange={(n) => update({ sessions: { providerIdleSuspendMemoryReserveMiB: n } })}
            wrapperClassName="w-24"
            className="h-8 text-xs"
          />
        </SettingRow>
        <SettingRow
          label="Auto-compact at"
          help="After a turn, compact a session when its context reaches this share of its window."
          hint="Provider default: the provider compacts at its own limit, and factory scout rounds compact at 60,000 tokens or half the window, whichever is smaller. A share here replaces that rule wherever CodeDen decides when to compact, and shows as a marker on a session's context meter. The compaction is a turn of its own, so its cost shows in usage like any other."
        >
          <Segmented<string>
            value={
              settings.sessions.autoCompact.thresholdPercent == null
                ? "off"
                : String(settings.sessions.autoCompact.thresholdPercent)
            }
            onChange={(v) =>
              update({
                sessions: {
                  autoCompact: { thresholdPercent: v === "off" ? null : Number(v) },
                },
              })
            }
            options={[
              { value: "off", label: "Provider default" },
              { value: "50", label: "50%" },
              { value: "60", label: "60%" },
              { value: "70", label: "70%" },
              { value: "80", label: "80%" },
              { value: "90", label: "90%" },
            ]}
          />
        </SettingRow>
        <SettingRow
          label="Compact while idle"
          help="Also compact a session after it sits idle, instead of waiting for its next turn."
          hint="Off by default: a summary nobody returns to still costs tokens, and the cost lands in usage like any turn. With a threshold above, an idle session compacts only once it is over it; without one, any idle session with a reported context qualifies. A message on its way always takes over."
        >
          <Switch
            checked={settings.sessions.autoCompact.idleMinutes != null}
            onCheckedChange={(v) =>
              update({
                sessions: {
                  autoCompact: {
                    idleMinutes: v ? (settings.sessions.autoCompact.idleMinutes ?? 60) : null,
                  },
                },
              })
            }
          />
        </SettingRow>
        <SettingRow label="Idle for" help="How long a session sits idle before it is compacted.">
          <Segmented<string>
            value={String(settings.sessions.autoCompact.idleMinutes ?? 60)}
            onChange={(v) => update({ sessions: { autoCompact: { idleMinutes: Number(v) } } })}
            options={[
              {
                value: "15",
                label: "15m",
                disabled: settings.sessions.autoCompact.idleMinutes == null,
                title: "Turn on “Compact while idle” first",
              },
              {
                value: "60",
                label: "1h",
                disabled: settings.sessions.autoCompact.idleMinutes == null,
                title: "Turn on “Compact while idle” first",
              },
              {
                value: "240",
                label: "4h",
                disabled: settings.sessions.autoCompact.idleMinutes == null,
                title: "Turn on “Compact while idle” first",
              },
            ]}
          />
        </SettingRow>
      </SettingsSection>
      <TokenSaverSettingsSection />
      <AgentEnvironmentSettings />
      <ModelDataPolicySettings />
      <GroupSharingSettings />
      <SettingsSection title="Background work">
        <SettingRow
          label="Automations"
          help="Master switch. Each automation is still off until you enable it."
        >
          <RowSwitch
            checked={settings.automations.enabled}
            onCheckedChange={(v) => update({ automations: { enabled: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Global factory kill switch"
          help={
            settings.factory.killSwitch
              ? "On: no project's factory loop runs."
              : "Stops every project's factory loop and all factory sessions at once."
          }
        >
          <KillSwitchButton scope="global" on={settings.factory.killSwitch} size="xs" />
        </SettingRow>
        <SettingRow
          label="Finish and pause for a restart"
          help="Every factory finishes its work in flight, saves its queue and resumes by itself when CodeDen next starts (e.g. after a PC restart)."
        >
          <FinishAndPauseButton size="xs" />
        </SettingRow>
        <UpdateModeSetting />
      </SettingsSection>
      <FactoryPreviewSettingsSection />
    </>
  );
}

const roles: { role: Role; label: string; help: string }[] = [
  { role: "orchestrator", label: "Orchestrator", help: "Your front door across projects." },
  { role: "pm", label: "Project managers", help: "Triage, planning and follow-up per project." },
  { role: "agent", label: "Agent sessions", help: "Default for new coding sessions." },
];

export function ProviderSettings() {
  const { settings, update } = useSettings();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  return (
    <>
      <div id="cli-updates" className="scroll-mt-4">
        <CliUpdates />
      </div>
      <SettingsSection
        title="Workflow skills"
        description="CodeDen's own skills: plan-first, test-first, debug-root-cause, verify-done and review-own-diff. Agents see one line about each and read a skill only when it applies."
      >
        <SettingRow
          label="Use the workflow skills"
          help="A skill of the same name in your project or home folder replaces CodeDen's. Changes apply when a session next starts."
        >
          <Switch
            aria-label="Use the workflow skills"
            checked={settings.workflowSkills.enabled}
            onCheckedChange={(enabled) => update({ workflowSkills: { enabled } })}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title="Repository agent config"
        description="A repository can carry agent config that changes an agent CLI's permissions, runs hooks and starts MCP servers. Only use it for repositories you trust."
      >
        <SettingRow
          label="Use a repository's own agent config"
          help="Off: a session doesn't start in a workspace that has .agents/settings.json, .agents/hooks.json or .agents/mcp_config.json, and says which files it found. On: the agent CLI reads them."
        >
          <Switch
            aria-label="Use a repository's own agent config"
            checked={settings.providers.repositoryAgentConfig}
            onCheckedChange={(v) => update({ providers: { repositoryAgentConfig: v } })}
          />
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title="Defaults per role"
        description="Each role can run on any provider. Changing the provider of the orchestrator or of project managers starts a fresh conversation for them on their next message."
      >
        {roles.map(({ role, label, help }) => {
          const current = settings.providers[role];
          const auto = current.provider === "auto";
          return (
            <SettingRow key={role} label={label} help={help} stacked>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="rounded-lg border border-border px-1 py-0.5">
                  <ModelPicker
                    providers={providers}
                    align="end"
                    placeholder="Auto"
                    value={
                      auto
                        ? null
                        : {
                            provider: current.provider,
                            model: current.model,
                            effort: current.effort,
                            speed: current.speed ?? null,
                          }
                    }
                    onChange={(next) => update({ providers: { [role]: next } })}
                    footer={(close) => (
                      <PickerFooterChoice
                        active={auto}
                        onClick={() => {
                          update({
                            providers: {
                              [role]: { provider: "auto", model: null, effort: null, speed: null },
                            },
                          });
                          close();
                        }}
                      >
                        Auto: the first ready provider and its default model
                      </PickerFooterChoice>
                    )}
                  />
                </div>
                <div className="min-w-0 flex-1 basis-64">
                  <div className="mb-1 text-2xs font-medium text-muted-foreground">
                    Models in order, tried when this one is limited
                  </div>
                  <RoleModelList role={role} providers={providers} />
                </div>
              </div>
            </SettingRow>
          );
        })}
        <SettingRow
          label="Switch model or provider automatically when one is limited"
          help="When a model hits its usage limit or its endpoint is unavailable, CodeDen retries it at most twice with a visible notice, then moves the role or agent session to the next model in its list (and to another provider when the list runs out), sends your message again and says which full model id it left and joined in the chat (and, for the orchestrator and PMs, in the inbox). The orchestrator and PMs move back once a limit has reset; agent sessions stay on the model they moved to. Off: the turn fails and waits for you."
        >
          <RowSwitch
            checked={settings.providers.autoSwitchOnLimit}
            onCheckedChange={(v) => update({ providers: { autoSwitchOnLimit: v } })}
          />
        </SettingRow>
        <SettingRow
          label="Switch back up when a higher model is healthy again"
          help="A model that hit its usage limit or stayed unavailable is benched, then checked with a cheap probe (never a real turn) once its cooldown expires — growing longer each time it still fails. When a higher model in the list answers again, CodeDen moves the session back up to it between turns, after at least five minutes on the current model, and says why in the chat. A model that may train is still never chosen for a project that blocks it. Off: no probing and no switching back up this way; a role still returns once a usage limit resets."
        >
          <Switch
            checked={settings.providers.autoHealthSwitch}
            onCheckedChange={(v) => update({ providers: { autoHealthSwitch: v } })}
          />
        </SettingRow>
      </SettingsSection>
      <ModelVisibilitySettings />
      <CustomModelSettings />
      <RouterSettings />
      <ProviderHistorySettings />
    </>
  );
}

export function AutonomySettings() {
  const { settings, update } = useSettings();
  const { choose, dialog } = useUnrestrictedConfirm();
  const current = settings.autonomy.default;
  return (
    <SettingsSection
      title="Default permissions"
      description="From Read-only to Unrestricted, mapped onto each provider's native enforcement. Override per project, per session and per automation."
    >
      <div className="grid gap-2 p-3">
        {AUTONOMY_LEVELS.map((level) => {
          const a = AUTONOMY[level];
          const active = current === level;
          const danger = isUnrestricted(level);
          return (
            <button
              key={level}
              type="button"
              onClick={() => choose(level, (l) => update({ autonomy: { default: l } }))}
              className={cn(
                "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                danger
                  ? active
                    ? "border-status-failed/60 bg-status-failed/[0.07]"
                    : "border-status-failed/30 hover:bg-status-failed/5"
                  : active
                    ? "border-primary/50 bg-primary/[0.06]"
                    : "border-border hover:bg-accent/40",
              )}
            >
              <a.icon className={cn("mt-0.5 size-4", a.tone)} />
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium">
                  {a.label}
                  {level === "auto" && (
                    <span className="ml-2 text-2xs font-normal text-muted-foreground">
                      recommended
                    </span>
                  )}
                  {danger && (
                    <span className="ml-2 text-2xs font-normal text-status-failed">
                      danger: never asks
                    </span>
                  )}
                </span>
                <span className="block text-2xs text-muted-foreground">{a.description}</span>
              </span>
            </button>
          );
        })}
      </div>
      {dialog}
      <SettingRow
        label="Risky actions"
        help="Writes outside the worktree, force pushes, deleting branches, global installs, unlisted network hosts and secrets access always go to your inbox in Auto. Full also runs its own repo's issue and PR writes (create, comment, edit, review, ready) and lease force-pushes of unprotected branches, while secrets, writes outside the worktree, force pushes to main, downloaded code, publishing or deploying and other repositories still ask. Unrestricted runs all of those too, except the refusals it keeps (CodeDen's own credentials, agent logins and allow-lists, secrets), and records each auto-approval in the audit trail."
      >
        <span className="text-2xs text-muted-foreground">
          Auto asks · Full allows some · Unrestricted never asks
        </span>
      </SettingRow>
    </SettingsSection>
  );
}

export function UtilitySettings() {
  const { settings, update } = useSettings();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const jobs = [
    ["followups", "Follow-up suggestions", "When the agent didn't suggest any itself."],
    ["sessionTitles", "Session titles", "Short titles from the first message."],
    ["noticeSummaries", "Notice summaries", "One-line summaries in PM wake-ups."],
    [
      "handoffSummaries",
      "Handoff summaries",
      "What a session did, in the brief of a handoff. Off: its last reply.",
    ],
  ] as const;
  const utilityAuto = settings.utilityModel.provider === "auto";
  return (
    <SettingsSection
      title="Utility model"
      description="One small, cheap model for side jobs. Runs through an installed provider, no extra API key. It also writes read-aloud TL;DRs, chosen in Voice."
    >
      <SettingRow label="Model">
        <div className="rounded-lg border border-border px-1 py-0.5">
          <ModelPicker
            providers={providers}
            align="end"
            effort={false}
            placeholder="Auto (smallest available)"
            value={
              utilityAuto
                ? null
                : {
                    provider: settings.utilityModel.provider,
                    model: settings.utilityModel.model,
                    speed: settings.utilityModel.speed ?? null,
                    effort: null,
                  }
            }
            onChange={(next) =>
              update({
                utilityModel: {
                  provider: next.provider,
                  model: next.model,
                  speed: next.speed ?? null,
                },
              })
            }
            footer={(close) => (
              <PickerFooterChoice
                active={utilityAuto}
                onClick={() => {
                  update({ utilityModel: { provider: "auto", model: null, speed: null } });
                  close();
                }}
              >
                Auto: the smallest available model
              </PickerFooterChoice>
            )}
          />
        </div>
      </SettingRow>
      {jobs.map(([key, label, help]) => (
        <SettingRow key={key} label={label} help={help}>
          <RowSwitch
            checked={settings.utilityModel.jobs[key]}
            onCheckedChange={(v) => update({ utilityModel: { jobs: { [key]: v } } })}
          />
        </SettingRow>
      ))}
    </SettingsSection>
  );
}
