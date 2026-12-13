import type { ModelInfo, ModelSpeed, ReasoningEffort } from "@codeden/contracts";
import { Check, Zap } from "lucide-react";
import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { EffortGlyph } from "./effort-glyph";
import { EFFORT_NAME, SPEED_NAME } from "./logic";

const ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:bg-accent";

/** Up and Down move between levels; Left goes back to the search box. */
function onColumnKeyDown(e: KeyboardEvent<HTMLDivElement>, onBack: () => void) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    onBack();
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort]"));
  const index = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    e.key === "Home"
      ? rows[0]
      : e.key === "End"
        ? rows.at(-1)
        : rows[Math.min(rows.length - 1, Math.max(0, index + (e.key === "ArrowDown" ? 1 : -1)))];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

/**
 * The selected model's effort levels, docked beside the model list. Lists nothing but a note
 * when the model has no levels, so switching models never resizes the popover.
 */
export function EffortColumn({
  modelLabel,
  missing,
  levels,
  value,
  defaultEffort,
  speeds,
  speed,
  onSpeed,
  onPick,
  onBack,
}: {
  modelLabel: string;
  /** The chosen model is no longer in the provider's list. */
  missing?: boolean;
  levels: ReasoningEffort[];
  /** The effort that will run (already resolved against the model's default). */
  value: ReasoningEffort | null;
  defaultEffort?: ReasoningEffort;
  speeds: NonNullable<ModelInfo["speeds"]>;
  speed?: ModelSpeed | null;
  onSpeed: (speed: ModelSpeed | null) => void;
  onPick: (effort: ReasoningEffort) => void;
  onBack: () => void;
}) {
  return (
    <div
      data-picker-effort
      className="flex min-h-0 w-44 shrink-0 flex-col border-l border-border bg-muted/30 overflow-y-auto max-sm:max-h-[min(18rem,40dvh)] max-sm:w-full max-sm:border-t max-sm:border-l-0"
    >
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 border-b border-border px-3 py-2 text-xs">
        <span className="font-medium text-muted-foreground">Effort</span>
        <span className="min-w-0 wrap-anywhere text-xs text-foreground">{modelLabel}</span>
      </div>
      {levels.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">
          {missing
            ? "This model isn't in the provider's list any more. Pick another to set its effort."
            : "This model has no effort levels."}
        </p>
      ) : (
        <div
          role="radiogroup"
          aria-label="Reasoning effort"
          className="flex shrink-0 flex-col gap-0.5 p-1.5 max-sm:grid max-sm:grid-cols-3"
          onKeyDown={(e) => onColumnKeyDown(e, onBack)}
        >
          {levels.map((level, i) => {
            const selected = level === value;
            return (
              // biome-ignore lint/a11y/useSemanticElements: a row button with roving focus; picking it also closes the picker.
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={selected}
                data-effort={level}
                tabIndex={selected || (value === null && i === 0) ? 0 : -1}
                className={cn(
                  ROW,
                  "max-sm:gap-1 max-sm:px-1",
                  selected && "text-foreground max-sm:bg-accent",
                )}
                onClick={() => onPick(level)}
              >
                <EffortGlyph level={i + 1} of={levels.length} />
                <span className="min-w-0 flex-1 truncate">{EFFORT_NAME[level]}</span>
                {level === defaultEffort && !selected && (
                  <span className="text-2xs text-muted-foreground/80 max-sm:hidden">Default</span>
                )}
                {selected && <Check className="size-3.5" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
      {speeds.length > 0 && (
        <div className="mt-auto space-y-1.5 border-t border-border px-3 py-2.5">
          <label className="block text-xs max-sm:flex max-sm:items-center max-sm:gap-3">
            <span className="mb-1.5 flex items-center gap-1 font-medium max-sm:mb-0">
              <Zap aria-hidden className="size-3.5" /> Speed
            </span>
            <select
              className="h-8 w-full rounded-md border border-border bg-background px-1.5 text-xs"
              value={speed ?? ""}
              onChange={(e) => onSpeed(speeds.find((s) => s.id === e.target.value)?.id ?? null)}
            >
              <option value="">Provider default</option>
              {speeds.map((s) => (
                <option key={s.id} value={s.id} title={s.description}>
                  {SPEED_NAME[s.id]}
                </option>
              ))}
            </select>
          </label>
          <p className="text-2xs leading-snug text-muted-foreground">
            {speeds.find((s) => s.id === speed)?.description ?? "Faster speeds may cost more."}
          </p>
        </div>
      )}
    </div>
  );
}

/** Focus the checked level (or the first) inside a picker popover. */
export function focusEffort(root: HTMLElement | null): boolean {
  const column = root?.querySelector("[data-picker-effort]");
  const row =
    column?.querySelector<HTMLElement>('[data-effort][aria-checked="true"]') ??
    column?.querySelector<HTMLElement>("[data-effort],select");
  row?.focus();
  return Boolean(row);
}
