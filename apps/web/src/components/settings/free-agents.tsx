import {
  FREEPI_SUBPROVIDER,
  freeModelBlockReason,
  type ModelInfo,
  OPENCODE_PROVIDER_ID,
  PI_PROVIDER_ID,
  type ProviderInfo,
  SERVICE_TURN_LIMITS,
  type SetupCheck,
} from "@codeden/contracts";
import { BrandMark } from "@/components/common/bits";
import { InfoHint } from "@/components/common/info-hint";
import { isHidden } from "@/components/composer/model-picker/hidden";
import { providerAvailability } from "@/components/composer/model-picker/logic";
import { useHiddenModels } from "@/components/composer/model-picker/use-model-settings";
import { Switch } from "@/components/ui/switch";
import { useUsageReport } from "@/components/usage/api";
import { localToday, tokens } from "@/components/usage/format";
import { modelIdentity } from "@/lib/model-names";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SettingsSection, useSettings } from "./settings-ui";

interface FreeAgent {
  /** Its logo, and its key in the usage report. */
  id: string;
  name: string;
  /** The provider that runs it. */
  provider: string;
  /** It is one service inside that provider: its models start with `<service>/`. */
  service?: string;
  connect: string;
  /** It runs one turn in each chat left open in its app. */
  perChat?: boolean;
  /** Usage counts it on its own. */
  usage?: boolean;
}

const AGENTS: readonly FreeAgent[] = [
  {
    id: "freecode",
    name: "freecode",
    provider: "freecode",
    connect: "Open freecode and start a chat that listens to CodeDen.",
    perChat: true,
    usage: true,
  },
  {
    id: FREEPI_SUBPROVIDER,
    name: "Freepi",
    provider: PI_PROVIDER_ID,
    service: FREEPI_SUBPROVIDER,
    connect: "Add Freepi to Pi's models.json with your Freepi key.",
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
    service: "opencode-go",
    connect: "Run opencode auth login and choose OpenCode Go.",
  },
  {
    id: "kilo",
    name: "Kilo",
    provider: PI_PROVIDER_ID,
    service: "kilo",
    connect: "Add Kilo to Pi's models.json with your Kilo key.",
  },
];

/** The agent's free models, as its provider lists them now. */
export function freeAgentModels(
  agent: Pick<FreeAgent, "service">,
  provider: ProviderInfo | undefined,
): ModelInfo[] {
  return (provider?.models ?? []).filter(
    (m) =>
      freeModelBlockReason(m, provider?.id) === null &&
      (!agent.service || m.id.startsWith(`${agent.service}/`)),
  );
}

function parallelText(agent: FreeAgent, models: readonly ModelInfo[]): string {
  const limit = SERVICE_TURN_LIMITS[agent.id];
  if (limit) return `${limit} at once`;
  if (agent.perChat) {
    const chats = models.reduce((n, m) => n + (m.parallelTurns ?? 0), 0);
    return `One per open chat, ${chats} open now`;
  }
  return "No limit of its own";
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
  const { hidden, setHidden } = useHiddenModels();
  const models = freeAgentModels(agent, provider);
  const running = models.filter((m) => !m.unavailable);
  const availability = providerAvailability(agent.provider, checks);
  const connected = availability.ready && running.length > 0;
  const disabled = settings.providers.disabled;
  const providerOff = disabled.includes(agent.provider);
  const ids = models.map((m) => m.id);
  const on =
    !providerOff &&
    (!agent.service || ids.length === 0 || ids.some((id) => !isHidden(hidden, agent.provider, id)));
  const steps = models.find((m) => m.unavailable)?.unavailable?.reason;
  const setOn = (next: boolean) => {
    if (agent.service) return setHidden(agent.provider, ids, !next);
    update({
      providers: {
        disabled: next
          ? disabled.filter((id) => id !== agent.provider)
          : [...disabled, agent.provider],
      },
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
          <div className="flex items-center gap-1">
            <span>{agent.connect}</span>
            {steps && <InfoHint label={`Connect ${agent.name}`}>{steps}</InfoHint>}
          </div>
        )}
        {providerOff && agent.service && (
          <p>{provider?.displayName ?? agent.provider} is off in Providers.</p>
        )}
        <p>
          {parallelText(agent, models)}
          {today && ` · Today: ${today.turns} turns, ${tokens(today.tokens)} tokens`}
        </p>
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
        disabled={agent.service ? providerOff || ids.length === 0 : !provider}
        aria-label={agent.service ? `Show ${agent.name} in the model picker` : `Use ${agent.name}`}
        onCheckedChange={setOn}
      />
    </div>
  );
}

/** Settings → Free agents: every free source in one place, read from what the app already knows. */
export function FreeAgentsSettings() {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const checks = useSetupStatus({ staleTime: 60_000 });
  const day = localToday();
  const usage = useUsageReport({ from: day, to: day });
  return (
    <SettingsSection
      title="Free agents"
      description="Every free coding agent CodeDen can use, and whether it is connected."
      hint="Turning off freecode or DeepAI Code stops new work on it. The others run inside OpenCode or Pi, so turning one off only hides its models from the model picker. To stop them completely, turn off OpenCode or Pi in Providers."
    >
      {AGENTS.map((agent) => {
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
  );
}
