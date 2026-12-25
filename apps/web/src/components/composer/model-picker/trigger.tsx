import type { ModelSpeed, ProviderInfo, ReasoningEffort } from "@codeden/contracts";
import { ChevronDown, Sparkles, Zap } from "lucide-react";
import type { ComponentProps } from "react";
import { BrandMark, ProviderMark } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { modelIdentity } from "@/lib/model-names";
import { cn } from "@/lib/utils";
import { EffortGlyph } from "./effort-glyph";
import {
  DEFAULT_MODEL_ID,
  EFFORT_NAME,
  modelName,
  type ResolvedModel,
  SPEED_NAME,
  triggerText,
} from "./logic";

export const TRIGGER_CLASS =
  "h-7 gap-1.5 px-2 text-xs font-normal text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground";

/**
 * In a composer on a touch screen: a row wraps by its items' full widths, before any shrinks, so a
 * long model name would push the microphone and Send to a second row. Ask for less, grow into the rest.
 */
export const COMPOSER_TRIGGER_CLASS = "touch:max-w-fit touch:grow touch:basis-40";

/** The picker's button: provider mark, model, and the effort as bars plus its name. */
export function PickerTrigger({
  providerId,
  provider,
  resolved,
  modelId,
  effort,
  speed,
  levels,
  placeholder,
  ready,
  className,
  ...props
}: ComponentProps<"button"> & {
  providerId: string | null;
  provider: ProviderInfo | undefined;
  resolved: ResolvedModel;
  /** Shown when the provider (and so the model) isn't known to the runner. */
  modelId: string | null;
  effort: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  levels: ReasoningEffort[];
  placeholder: string;
  ready: boolean;
}) {
  // Without the provider's list (runner offline) the stored id is all there is to show.
  const unlisted =
    modelId === null || modelId === DEFAULT_MODEL_ID ? `${providerId} · Default` : modelId;
  const text = providerId ? (provider ? triggerText(provider, resolved) : unlisted) : placeholder;
  const identity = resolved.model
    ? modelIdentity(resolved.model.id, providerId ?? undefined)
    : null;
  const name = providerId
    ? provider
      ? [provider.displayName, modelName(resolved)].filter(Boolean).join(" ")
      : unlisted
    : placeholder;
  const label = [
    `Provider and model: ${name}`,
    effort ? `${EFFORT_NAME[effort]} effort` : null,
    speed ? `${SPEED_NAME[speed]} speed` : null,
    ready ? null : "provider not ready",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      title={label.replace("Provider and model: ", "")}
      // Shrinks in a narrow composer: the model name truncates before anything overflows.
      className={cn(TRIGGER_CLASS, "min-w-0 shrink", className)}
      {...props}
    >
      {providerId ? (
        <span className="relative flex shrink-0">
          {identity?.mark ? (
            <BrandMark
              brand={identity.mark.id}
              label={identity.mark.name}
              className="size-3.5 text-[8px]"
            />
          ) : (
            <ProviderMark provider={providerId} className="size-3.5 text-[8px]" />
          )}
          {!ready && (
            <span
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-status-waiting ring-1 ring-background"
            />
          )}
        </span>
      ) : (
        <Sparkles className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className="min-w-0 max-w-44 truncate text-foreground/85">
        {text}
        {identity?.service && (
          <span className="text-muted-foreground"> · {identity.service.name}</span>
        )}
      </span>
      {effort && (
        <span className="flex shrink-0 items-center gap-1.5 pl-0.5">
          <EffortGlyph level={levels.indexOf(effort) + 1} of={levels.length} />
          {EFFORT_NAME[effort]}
        </span>
      )}
      {speed && speed !== "standard" && (
        <span className="flex shrink-0 items-center gap-1">
          <Zap className="size-3.5 fill-current text-amber-600 dark:text-amber-400" aria-hidden />
          {speed === "ultrafast" && "Ultra"}
        </span>
      )}
      <ChevronDown className="size-3 shrink-0 opacity-50" aria-hidden />
    </Button>
  );
}
