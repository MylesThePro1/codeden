import {
  type ApprovedPaidModels,
  freeModelBlockReason,
  freeModels,
  type ModelInfo,
  type ProviderInfo,
  type ReasoningEffort,
  type RoleDefaults,
  type SetupCheck,
} from "@codeden/contracts";
import { useApprovedPaidModels } from "@/components/composer/model-picker/use-model-settings";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";

/** What is suggested for every job, best first: the newest model of a family, thinking hard. */
const SUGGESTED = [
  { provider: "claude", family: "opus" },
  { provider: "codex", family: "astra" },
  { provider: "antigravity", family: "neon" },
];

export interface SuggestedAgent {
  choice: Omit<RoleDefaults, "models">;
  /** "Claude Code with Opus on high effort". */
  name: string;
}

/** `gpt-6.3-astra` → [6, 3]; an alias such as `opus` names none and always runs the newest. */
const versionOf = (id: string) => (id.match(/\d+/g) ?? []).map(Number);

function isNewer(a: ModelInfo, b: ModelInfo): boolean {
  const [x, y] = [versionOf(a.id), versionOf(b.id)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if (x[i] !== y[i]) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** The family's own model, not a variant of it: its name ends the id. */
function newestOf(models: readonly ModelInfo[], family: string): ModelInfo | undefined {
  const own = models.filter(
    (m) =>
      m.id
        .toLowerCase()
        .split(/[^a-z0-9.]+/)
        .at(-1) === family,
  );
  return own.find((m) => m.id === family) ?? own.sort((a, b) => (isNewer(a, b) ? -1 : 1))[0];
}

/**
 * One of the families above, else the first model that may run (free, or a paid model the owner
 * approved) of what is set up: the server refuses any other choice. Null when there is none:
 * then the person picks from what they have.
 */
export function suggestAgent(
  providers: readonly ProviderInfo[],
  checks: readonly SetupCheck[] | undefined,
  disabled: readonly string[],
  approvedPaidModels?: ApprovedPaidModels,
): SuggestedAgent | null {
  if (!checks) return null;
  const isSetUp = (id: string) => {
    const check = checks.find((c) => c.id === id);
    return (
      !disabled.includes(id) && check?.installed && check.loggedIn && check.fix?.kind !== "upgrade"
    );
  };
  const suggest = (provider: ProviderInfo, model: ModelInfo | undefined, runs = model) => {
    const effort: ReasoningEffort | null = runs?.efforts.includes("high") ? "high" : null;
    return {
      choice: { provider: provider.id, model: model?.id ?? null, effort, speed: null },
      name: `${provider.displayName}${model ? ` with ${model.label}` : ""}${effort ? " on high effort" : ""}`,
    };
  };
  for (const { provider: id, family } of SUGGESTED) {
    const provider = providers.find((p) => p.id === id);
    if (!provider || !isSetUp(id)) continue;
    const model = newestOf(provider.models, family);
    // An account without that model: the provider's own default.
    const runs = model ?? provider.models.find((m) => m.isDefault) ?? provider.models[0];
    if (freeModelBlockReason(runs, id, approvedPaidModels) === null)
      return suggest(provider, model, runs);
  }
  const free = freeModels(providers, approvedPaidModels).find(({ provider }) =>
    isSetUp(provider.id),
  );
  return free ? suggest(free.provider, free.model) : null;
}

/** The agent to suggest for every job, from what is set up on this computer. */
export function useSuggestedAgent(): SuggestedAgent | null {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const disabled = useSnapshotData((s) => s.settings.providers.disabled, []);
  const approvedPaidModels = useApprovedPaidModels();
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  return suggestAgent(providers, checks, disabled, approvedPaidModels);
}
