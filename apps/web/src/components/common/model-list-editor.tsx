import type { ProviderInfo, ReasoningEffort } from "@codeden/contracts";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { Button } from "@/components/ui/button";

/** One ordered model entry: a provider's model and, optionally, the effort to run it at. */
export interface ModelListEntry {
  provider: string;
  model: string;
  effort?: ReasoningEffort | null;
}

/**
 * An ordered list of models, tried in order when the current one is at its usage limit or
 * unavailable. Entries move up and down, are removed, and are added with the model picker.
 */
export function ModelListEditor({
  value,
  onChange,
  providers,
  emptyText = "None.",
  addLabel = "Add a model",
}: {
  value: readonly ModelListEntry[];
  onChange: (next: ModelListEntry[]) => void;
  providers: ProviderInfo[];
  emptyText?: string;
  addLabel?: string;
}) {
  const name = (m: ModelListEntry) => {
    const provider = providers.find((p) => p.id === m.provider);
    const model = provider?.models.find((x) => x.id === m.model);
    return `${provider?.displayName ?? m.provider}${model ? ` · ${model.label}` : ` · ${m.model}`}`;
  };
  const move = (from: number, to: number) => {
    const next = [...value];
    const [entry] = next.splice(from, 1);
    if (entry) next.splice(to, 0, entry);
    onChange(next);
  };
  const add = (next: {
    provider: string;
    model: string | null;
    effort: ReasoningEffort | null;
  }) => {
    if (next.provider === "auto") return;
    const provider = providers.find((p) => p.id === next.provider);
    const model =
      next.model ?? provider?.models.find((m) => m.isDefault)?.id ?? provider?.models[0]?.id;
    if (!model) return;
    if (value.some((m) => m.provider === next.provider && m.model === model)) return;
    onChange([...value, { provider: next.provider, model, effort: next.effort }]);
  };
  return (
    <div className="space-y-2">
      {value.length === 0 ? (
        <p className="text-2xs text-muted-foreground">{emptyText}</p>
      ) : (
        <ol className="space-y-1">
          {value.map((m, i) => (
            <li
              key={`${m.provider}::${m.model}`}
              className="flex items-center gap-1 rounded-md border border-border bg-background/40 py-0.5 pl-2 pr-0.5 text-xs"
            >
              <span className="min-w-0 flex-1 truncate">
                <span className="mr-1.5 text-muted-foreground">{i + 1}.</span>
                {name(m)}
                {m.effort && <span className="ml-1 text-muted-foreground">({m.effort})</span>}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-6"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
              >
                <ArrowUp className="size-3" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-6"
                aria-label="Move down"
                disabled={i === value.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown className="size-3" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-6"
                aria-label="Remove"
                onClick={() => onChange(value.filter((_, j) => j !== i))}
              >
                <X className="size-3" />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <div className="inline-flex rounded-lg border border-border px-1 py-0.5">
        <ModelPicker
          providers={providers}
          value={null}
          placeholder={addLabel}
          effort={false}
          speed={false}
          onChange={add}
        />
      </div>
    </div>
  );
}
