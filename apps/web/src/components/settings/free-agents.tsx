import {
  type AnySecretKey,
  FREEBUFF_PROVIDER_ID,
  FREECODE_DEFAULT_MODEL,
  FREEPI_SUBPROVIDER,
  freecodeStartPrompt,
  freeModelBlockReason,
  freeModels,
  type ModelInfo,
  OPENCODE_PROVIDER_ID,
  PI_PROVIDER_ID,
  type ProviderInfo,
  SERVICE_TURN_LIMITS,
  type SetupCheck,
  serviceKey,
  withTurnedOff,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { BrandMark } from "@/components/common/bits";
import { InfoHint } from "@/components/common/info-hint";
import { providerAvailability } from "@/components/composer/model-picker/logic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useUsageReport } from "@/components/usage/api";
import { localToday, tokens } from "@/components/usage/format";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { modelIdentity } from "@/lib/model-names";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SecretField } from "./secret-field";
import { SettingsSection, useSettings } from "./settings-ui";

interface FreeAgent {
  /** Its logo, and its key in the usage report. */
  id: string;
  name: string;
  /** The provider that runs it. */
  provider: string;
  /** Another provider that can run the same service, used when it has the service's models. */
  alsoOn?: string;
  /** It is one service inside that provider: its models start with `<service>/`. */
  service?: string;
  connect: string;
  /** The keychain secret its token is stored in, when the agent takes one. */
  tokenSecret?: AnySecretKey;
  /** A note shown under the row, for the agent's own limits. */
  note?: string;
  /** It runs one turn in each chat left open in its app. */
  perChat?: boolean;
  /** Its public terms want a person to send; the user may turn on automatic sending. */
  bySelf?: string;
  /** Usage counts it on its own. */
  usage?: boolean;
  /** Text a button copies for the user to send in the agent's own app (freecode: its start message). */
  copyPrompt?: string;
}

const AGENTS: readonly FreeAgent[] = [
  {
    id: "freecode",
    name: "freecode",
    provider: "freecode",
    connect: "Open a freecode chat with Full access and send this prompt once.",
    perChat: true,
    usage: true,
    copyPrompt: freecodeStartPrompt(FREECODE_DEFAULT_MODEL),
  },
  {
    id: FREEPI_SUBPROVIDER,
    name: "Freepi",
    provider: PI_PROVIDER_ID,
    service: FREEPI_SUBPROVIDER,
    connect: "Add your Freepi key to Pi.",
    usage: true,
  },
  {
    id: "deepai",
    name: "DeepAI Code",
    provider: "deepai",
    connect: "Install the DeepAI Code app and sign in.",
    usage: true,
  },
  {
    id: "freebuff",
    name: "Freebuff",
    provider: FREEBUFF_PROVIDER_ID,
    connect: "Install Freebuff and sign in.",
    bySelf:
      "Off: you send each message in the Freebuff app. On: CodeDen sends it through Freebuff's CLI, with 1–2 minutes between messages. Freebuff's terms only allow this with its written permission.",
    usage: true,
  },
  {
    id: "opencode",
    name: "OpenCode Zen",
    provider: OPENCODE_PROVIDER_ID,
    service: "opencode",
    connect: "Run opencode auth login and choose OpenCode Zen.",
  },
  {
    id: "opencode-go",
    name: "OpenCode Go",
    provider: OPENCODE_PROVIDER_ID,
    alsoOn: PI_PROVIDER_ID,
    service: "opencode-go",
    connect: "Run opencode auth login and choose OpenCode Go, or add it to Pi.",
  },
  {
    id: "kilo",
    name: "Kilo",
    provider: PI_PROVIDER_ID,
    service: "kilo",
    connect: "Add your Kilo key to Pi.",
  },
  {
    id: "capy",
    name: "Capy",
    provider: "capy",
    connect: "Save your Capy API token, then run capy dock on this computer.",
    tokenSecret: "capy.apiKey",
    bySelf:
      "Particle-1 always runs by itself. GLM and DeepSeek are paid for by ads in Capy's own app. Off: you send those there. On: CodeDen tries to send them, which works once Capy has allowed your account.",
    note: "Capy's free plan may not cover commercial work. Ask Capy before using it for a business.",
  },
];

/** The agent's free models, as its provider lists them now. */
function freeAgentModels(
  agent: Pick<FreeAgent, "service">,
  provider: ProviderInfo | undefined,
): ModelInfo[] {
  return (provider?.models ?? []).filter(
    (m) =>
      freeModelBlockReason(m, provider?.id) === null &&
      (!agent.service || m.id.startsWith(`${agent.service}/`)),
  );
}

/** The agent on the provider that has its models: its own, or else the other one it runs on. */
function placed(agent: FreeAgent, providers: readonly ProviderInfo[]): FreeAgent {
  const has = (id: string) =>
    freeAgentModels(
      agent,
      providers.find((p) => p.id === id),
    ).some((m) => !m.unavailable);
  return agent.alsoOn && !has(agent.provider) && has(agent.alsoOn)
    ? { ...agent, provider: agent.alsoOn }
    : agent;
}

/** Whether new work may use the agent, by the user's switches. */
function isOn(
  agent: FreeAgent,
  off: { disabled: readonly string[]; servicesOff: readonly string[] },
): boolean {
  return (
    !off.disabled.includes(agent.provider) &&
    !(agent.service && off.servicesOff.includes(serviceKey(agent.provider, agent.service)))
  );
}

function parallelText(agent: FreeAgent, models: readonly ModelInfo[]): string {
  const limit = SERVICE_TURN_LIMITS[agent.id];
  if (limit) return `Up to ${limit} at once`;
  if (agent.perChat) {
    const chats = models.reduce((n, m) => n + (m.parallelTurns ?? 0), 0);
    return `${chats} ${chats === 1 ? "chat" : "chats"} open`;
  }
  return "No set limit";
}

/** A short button that copies text to the clipboard and confirms with a tick. */
function CopyPromptButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="xs"
      variant="outline"
      data-testid="copy-start-prompt"
      onClick={() =>
        void copyWithFeedback(text, "Prompt copied. Send it in the freecode chat.").then((ok) =>
          setCopied(ok),
        )
      }
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      {copied ? "Copied" : "Copy prompt"}
    </Button>
  );
}

function FreeAgentRow({
  agent,
  provider,
  checks,
  checking,
  today,
}: {
  agent: FreeAgent;
  provider: ProviderInfo | undefined;
  checks: readonly SetupCheck[] | undefined;
  checking: boolean;
  today: { turns: number; tokens: number } | null;
}) {
  const { settings, update } = useSettings();
  const models = freeAgentModels(agent, provider);
  const running = models.filter((m) => !m.unavailable);
  const availability = providerAvailability(agent.provider, checks);
  const connected = availability.ready && running.length > 0;
  const { disabled, servicesOff } = settings.providers;
  const providerOff = disabled.includes(agent.provider);
  const on = isOn(agent, settings.providers);
  const steps = models.find((m) => m.unavailable)?.unavailable?.reason;
  const setOn = (next: boolean) => {
    const flip = (list: readonly string[], key: string) =>
      next ? list.filter((k) => k !== key) : [...list, key];
    update({
      providers: agent.service
        ? { servicesOff: flip(servicesOff, serviceKey(agent.provider, agent.service)) }
        : { disabled: flip(disabled, agent.provider) },
    });
  };
  return (
    <div className="flex items-start gap-3 px-4 py-3" data-testid={`free-agent-${agent.id}`}>
      <BrandMark brand={agent.id} label={agent.name} className="mt-0.5 size-5" />
      <div className="min-w-0 flex-1 space-y-1 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-foreground">
          {agent.name}
          <span
            className={cn(
              "text-xs font-normal",
              checking || !on
                ? "text-muted-foreground"
                : connected
                  ? "text-status-done"
                  : "text-status-waiting",
            )}
          >
            {!on ? "Off" : checking ? "Checking…" : connected ? "Connected" : "Not connected"}
          </span>
        </div>
        {!connected && !checking && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{agent.connect}</span>
            {steps && <InfoHint label={`Connect ${agent.name}`}>{steps}</InfoHint>}
            {agent.copyPrompt && <CopyPromptButton text={agent.copyPrompt} />}
          </div>
        )}
        {agent.tokenSecret && (
          <SecretField secret={agent.tokenSecret} label={`${agent.name} API token`} />
        )}
        {providerOff && agent.service && (
          <p>{provider?.displayName ?? agent.provider} is off in Providers.</p>
        )}
        <p>
          {parallelText(agent, models)}
          {today !== null &&
            today.turns > 0 &&
            ` · ${today.turns} turns and ${tokens(today.tokens)} tokens today`}
          {agent.note && <InfoHint label={`About ${agent.name}`}>{agent.note}</InfoHint>}
        </p>
        {agent.bySelf && (
          <div className="flex items-center gap-2">
            <Switch
              checked={settings.providers.automaticSend.includes(agent.provider)}
              aria-label={`Send to ${agent.name} automatically`}
              onCheckedChange={(next) =>
                update({
                  providers: {
                    automaticSend: next
                      ? [...settings.providers.automaticSend, agent.provider]
                      : settings.providers.automaticSend.filter((id) => id !== agent.provider),
                  },
                })
              }
            />
            <span>Send automatically</span>
            <InfoHint label="Send automatically">{agent.bySelf}</InfoHint>
          </div>
        )}
        {models.length > 0 && (
          <details>
            <summary className="w-fit cursor-pointer hover:text-foreground">
              {models.length} free {models.length === 1 ? "model" : "models"}
            </summary>
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {models.map((m) => (
                <li
                  key={m.id}
                  title={m.id}
                  className={cn(
                    "rounded-md border border-border px-2 py-0.5",
                    !m.unavailable && "text-foreground",
                  )}
                >
                  {modelIdentity(m.id, agent.provider).name}
                  {m.unavailable && " (not running)"}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <Switch
        checked={on}
        disabled={Boolean(agent.service) && providerOff}
        aria-label={`Use ${agent.name}`}
        onCheckedChange={setOn}
      />
    </div>
  );
}

/** Settings → Free agents: every free source in one place, read from what the app already knows. */
export function FreeAgentsSettings() {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const checks = useSetupStatus({ staleTime: 60_000 });
  const { settings } = useSettings();
  const off = settings.providers;
  // Something could run on its own before the switches, and nothing can now.
  const stopped =
    freeModels(providers).length > 0 && freeModels(withTurnedOff(providers, off)).length === 0;
  const day = localToday();
  const usage = useUsageReport({ from: day, to: day });
  return (
    <>
      <SettingsSection
        title="Free agents"
        description="Coding agents you can use at no cost."
        hint="Turning one off stops new work on it. Sessions already running can finish. Freepi, Kilo, Freebuff and Capy are only used where you choose one of their models."
      >
        {stopped && (
          <p role="status" className="px-4 py-3 text-xs text-status-waiting">
            {AGENTS.some((a) => isOn(placed(a, providers), off))
              ? "Nothing that is on can be picked automatically. New sessions wait unless you choose a model for them."
              : "Every free agent is off. New sessions wait until you turn one on."}
          </p>
        )}
        {AGENTS.map((listed) => {
          const agent = placed(listed, providers);
          const spent = usage.data?.series.provider.find((s) => s.key === agent.id);
          return (
            <FreeAgentRow
              key={agent.id}
              agent={agent}
              provider={providers.find((p) => p.id === agent.provider)}
              checks={checks.data?.checks}
              checking={checks.isPending}
              today={
                agent.usage && usage.data
                  ? { turns: spent?.turns ?? 0, tokens: spent?.tokens ?? 0 }
                  : null
              }
            />
          );
        })}
      </SettingsSection>
      <FreebuffChats />
    </>
  );
}

function FreebuffChats() {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects, []);
  const { data, isPending, refetch } = useQuery({
    queryKey: ["freebuff-chats"],
    queryFn: () => client.freebuff.chats(),
    staleTime: 60_000,
  });
  const [selected, setSelected] = useState<{ project: string; id: string } | null>(null);
  const { data: detail } = useQuery({
    queryKey: ["freebuff-chat", selected?.project, selected?.id],
    queryFn: () => client.freebuff.chat(selected?.project ?? "", selected?.id ?? ""),
    enabled: selected !== null,
  });
  const [copied, setCopied] = useState(false);
  const sentence = "Tell Freebuff to work through the freebuff-tasks folder.";
  const [project, setProject] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [writeResult, setWriteResult] = useState<string | null>(null);
  const writeTask = useMutation({
    mutationFn: () => client.freebuff.writeTask(project, { title, goal }),
    onSuccess: (r) => {
      setWriteResult(
        `Saved ${r.name}${r.labelReason ? `. Issue not labelled: ${r.labelReason}` : ""}`,
      );
      void queryClient.invalidateQueries({ queryKey: ["freebuff-tasks", project] });
    },
  });
  const { data: tasks } = useQuery({
    queryKey: ["freebuff-tasks", project],
    queryFn: () => client.freebuff.tasks(project),
    enabled: project !== "",
  });

  return (
    <SettingsSection
      title="Freebuff app chats"
      description="Your recent chats from the Freebuff desktop app, and tasks to hand to it."
    >
      <div className="px-4 py-3 text-xs text-muted-foreground space-y-2">
        <div className="flex items-center gap-2">
          <Button size="xs" variant="outline" onClick={() => void refetch()}>
            Refresh
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void copyWithFeedback(sentence, "Copied.").then((ok) => setCopied(ok))}
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            Copy start message
          </Button>
        </div>
        {isPending && <p>Reading…</p>}
        {!isPending && (!data?.projects || data.projects.length === 0) && (
          <p>No Freebuff chats on this computer yet.</p>
        )}
        {data?.projects?.map((p) => (
          <div key={p.name} className="space-y-1">
            <div className="font-medium text-foreground">{p.name}</div>
            {p.error && <p className="text-status-waiting">{p.error}</p>}
            {p.chats.map((c) => (
              <button
                key={c.id}
                type="button"
                className="block rounded border border-border p-2 text-left w-full"
                onClick={() => setSelected({ project: p.name, id: c.id })}
              >
                <div className="font-medium text-foreground">{c.title ?? "(untitled)"}</div>
                <div className="text-[11px]">
                  {c.project ?? ""}{" "}
                  {c.lastActivity ? `· ${new Date(c.lastActivity).toLocaleString()}` : ""} ·{" "}
                  {c.messageCount} messages
                </div>
              </button>
            ))}
          </div>
        ))}
        {selected && detail && (
          <div className="rounded border border-border p-2 space-y-1">
            <div className="font-medium text-foreground">{detail.title ?? "(untitled)"}</div>
            {detail.messages.map((m, i) => (
              <div key={m.text + String(i)}>
                <span className="font-medium">{m.role ?? "unknown"}: </span>
                <span>{m.text}</span>
              </div>
            ))}
          </div>
        )}
        <div className="space-y-2 pt-2">
          <div className="font-medium text-foreground">New task</div>
          <Select value={project} onValueChange={(value) => setProject(value ?? "")}>
            <SelectTrigger aria-label="Project" className="w-full">
              <SelectValue placeholder="Project" />
            </SelectTrigger>
            <SelectContent>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Input placeholder="Goal" value={goal} onChange={(e) => setGoal(e.target.value)} />
          <Button
            size="xs"
            onClick={() => writeTask.mutate()}
            disabled={!project || !title || !goal}
          >
            Save task
          </Button>
          {writeResult && <p role="status">{writeResult}</p>}
          {writeTask.error && (
            <p role="alert" className="text-status-waiting">
              {writeTask.error.message}
            </p>
          )}
          {tasks?.tasks?.map((t) => (
            <div key={t.name} className="text-[11px]">
              {t.status}: {t.title}
            </div>
          ))}
        </div>
      </div>
    </SettingsSection>
  );
}
