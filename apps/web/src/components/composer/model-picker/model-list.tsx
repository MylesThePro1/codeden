import type { ModelInfo } from "@codeden/contracts";
import { Command as CommandPrimitive } from "cmdk";
import { ArrowRight, Check, Eye, EyeOff, Search, Star, TriangleAlert } from "lucide-react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { BrandMark, ProviderMark } from "@/components/common/bits";
import { modelIdentity } from "@/lib/model-names";
import { cn } from "@/lib/utils";
import { detailText, type ModelGroup } from "./groups";
import { type Availability, type ModelRow, modelAvailability } from "./logic";

/**
 * Shown above the models of a provider that isn't set up on this machine. The models stay
 * pickable: detection can lag, and a session may already run on that provider.
 */
export function SetupNotice({
  name,
  availability,
  onOpenSetup,
}: {
  name: string;
  availability: Availability;
  onOpenSetup: () => void;
}) {
  return (
    <div
      className="mb-1.5 flex flex-col items-start gap-1 rounded-md border border-status-waiting/25 bg-status-waiting/[0.06] px-2.5 py-2 text-xs"
      data-picker-notice
    >
      <p className="flex items-center gap-1.5 font-medium text-foreground">
        <TriangleAlert className="size-3.5 text-status-waiting" aria-hidden />
        {name}: {availability.reason}
      </p>
      {availability.detail && <p className="text-muted-foreground">{availability.detail}</p>}
      {availability.command && (
        <p className="text-muted-foreground">
          Run <code className="rounded bg-muted px-1 py-0.5 font-mono">{availability.command}</code>{" "}
          in a terminal, then check again.
        </p>
      )}
      <button
        type="button"
        onClick={onOpenSetup}
        className="mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-medium text-primary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        Open setup <ArrowRight className="size-3" aria-hidden />
      </button>
    </div>
  );
}

/**
 * What of the project's own provider config was left out of this list (a file that isn't valid
 * JSON), so a model it defines may be missing (#643).
 */
export function ConfigNotice({ warnings }: { warnings: readonly string[] }) {
  return (
    <div
      className="mb-1.5 flex flex-col items-start gap-1 rounded-md border border-status-waiting/25 bg-status-waiting/[0.06] px-2.5 py-2 text-xs"
      data-picker-notice
    >
      {warnings.map((warning) => (
        <p key={warning} className="flex items-start gap-1.5 text-foreground">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-status-waiting" aria-hidden />
          {warning}
        </p>
      ))}
    </div>
  );
}

/** A small button inside a row; clicking it never picks the row. */
function RowAction({
  label,
  pressed,
  focusable,
  alwaysVisible,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  /** Only the highlighted row's actions are in the tab order. */
  focusable: boolean;
  alwaysVisible: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={focusable ? 0 : -1}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        "flex size-6 pointer-coarse:size-9 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
        !alwaysVisible &&
          "opacity-0 group-hover:opacity-100 group-data-[selected=true]:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      {children}
    </button>
  );
}

/**
 * A model's data-use label (#10): may train (a warning), no training, or unknown when unstated.
 * The tooltip adds retention and, when a source is catalogued, its link and check date.
 */
function DataPolicyBadge({ model }: { model: ModelInfo }) {
  const policy = model.dataPolicy;
  const training =
    policy?.training === "may-train"
      ? "may train on what it is sent"
      : policy?.training === "no-train"
        ? "does not train on what it is sent"
        : "training unknown";
  const retention =
    policy?.retention === "kept"
      ? "keeps data"
      : policy?.retention === "not-kept"
        ? "does not keep data"
        : "retention unknown";
  const source = policy?.source ? ` Source: ${policy.source}.` : "";
  const checked = policy?.checkedAt ? ` Checked ${policy.checkedAt}.` : "";
  const label =
    policy?.training === "may-train"
      ? "may train"
      : policy?.training === "no-train"
        ? "no training"
        : "unknown";
  return (
    <span
      title={`${training}; ${retention}.${source}${checked}`}
      className={cn(
        "shrink-0 rounded border px-1 text-3xs",
        policy?.training === "may-train"
          ? "border-status-waiting/50 font-medium text-status-waiting"
          : "border-border text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}

function Row({
  row,
  selected,
  highlighted,
  favorite,
  hidden,
  custom,
  blocked,
  service,
  approvedPaidModels,
  onPick,
  onToggleFavorite,
  onToggleHidden,
}: {
  row: ModelRow;
  selected: boolean;
  highlighted: boolean;
  favorite: boolean;
  hidden: boolean;
  custom: boolean;
  /** Blocked for this project by its data-use opt-in (#81): shown, but not pickable. */
  blocked?: boolean;
  /** Name who serves the model, where no heading above the row does. */
  service: boolean;
  /** Paid models the owner approved (`settings.providers.approvedPaidModels`). */
  approvedPaidModels?: readonly string[];
  onPick: (row: ModelRow) => void;
  onToggleFavorite?: (row: ModelRow) => void;
  onToggleHidden?: (row: ModelRow) => void;
}) {
  const { model, provider } = row;
  const unavailable = modelAvailability(model, provider.id, approvedPaidModels);
  const identity = modelIdentity(model.id, provider.id);
  const detail = detailText(row, service, approvedPaidModels);
  const title = `${identity.name} (${model.id})`;
  const blockedNote = blocked
    ? " Blocked for this project: it may train on what it is sent (allow open/free models in Settings → General → Model data use to use it)."
    : "";
  return (
    <CommandPrimitive.Item
      value={row.key}
      onSelect={() => onPick(row)}
      title={`${
        !unavailable.ready
          ? `${title}: ${unavailable.reason}${unavailable.command ? ` — run \`${unavailable.command}\`` : ""}`
          : model.description
            ? `${title}: ${model.description}`
            : title
      }${blockedNote}`}
      data-checked={selected}
      data-hidden={hidden || undefined}
      data-unavailable={!unavailable.ready || undefined}
      className="group flex min-h-12 py-2 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm outline-none select-none hover:bg-accent/60 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
    >
      {identity.mark ? (
        <BrandMark
          brand={identity.mark.id}
          label={identity.mark.name}
          className={cn(hidden && "opacity-50")}
        />
      ) : (
        <ProviderMark provider={provider.id} className={cn(hidden && "opacity-50")} />
      )}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span
          className={cn(
            "wrap-anywhere font-medium",
            (hidden || blocked || !unavailable.ready) && "text-muted-foreground",
          )}
        >
          {identity.name}
          <span className="sr-only">, {provider.displayName}</span>
        </span>
        {identity.date && (
          <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
            {identity.date}
          </span>
        )}
        {model.isDefault && provider.models.length > 1 && (
          <span className="shrink-0 rounded border border-border px-1 text-3xs text-muted-foreground">
            Default
          </span>
        )}
        {(model.dataPolicy?.training ?? "unknown") !== "unknown" && (
          <DataPolicyBadge model={model} />
        )}
        {blocked && (
          <span className="shrink-0 rounded border border-status-waiting/50 px-1 text-3xs font-medium text-status-waiting">
            Blocked
          </span>
        )}
        {custom && (
          <span className="shrink-0 rounded border border-border px-1 text-3xs text-muted-foreground">
            Custom
          </span>
        )}
        {hidden && (
          <span className="shrink-0 rounded border border-dashed border-border px-1 text-3xs text-muted-foreground">
            Hidden
          </span>
        )}
        {detail && (
          <span className="w-full text-xs leading-relaxed text-muted-foreground wrap-anywhere">
            {detail}
          </span>
        )}
      </span>
      {onToggleHidden && (
        <RowAction
          label={
            hidden ? `Show ${model.label} in the picker` : `Hide ${model.label} from the picker`
          }
          pressed={hidden}
          focusable={highlighted}
          alwaysVisible={hidden}
          onClick={() => onToggleHidden(row)}
        >
          {hidden ? (
            <Eye className="size-3" aria-hidden />
          ) : (
            <EyeOff className="size-3" aria-hidden />
          )}
        </RowAction>
      )}
      {onToggleFavorite && (
        <RowAction
          label={
            favorite ? `Remove ${model.label} from favourites` : `Add ${model.label} to favourites`
          }
          pressed={favorite}
          focusable={highlighted}
          alwaysVisible={favorite}
          onClick={() => onToggleFavorite(row)}
        >
          <Star
            className={cn("size-3", favorite && "fill-current text-status-waiting")}
            aria-hidden
          />
        </RowAction>
      )}
      <Check className={cn("size-3.5 shrink-0", !selected && "invisible")} aria-hidden />
    </CommandPrimitive.Item>
  );
}

/** Value of the row that shows or hides a tab's hidden models. */
const HIDDEN_TOGGLE = "::hidden";

/**
 * The search box and model list. Typing searches every provider the picker offers; with an
 * empty search the list shows the selected tab. Arrow keys and Enter come from the command
 * list; Left on an empty search moves to the rail, Right at the end moves to the effort column.
 */
export function ModelList({
  pinSelection,
  inputRef,
  query,
  onQueryChange,
  rows,
  groups,
  approvedPaidModels,
  availability,
  selectedKey,
  highlight,
  onHighlight,
  notice,
  empty,
  isFavorite,
  isHidden,
  isCustom,
  isBlocked,
  hiddenToggle,
  onPick,
  onToggleFavorite,
  onToggleHidden,
  onFocusRail,
  onFocusEffort,
}: {
  /** Crossing other rows on the way to Speed must not change the targeted model. */
  pinSelection?: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (q: string) => void;
  rows: ModelRow[];
  /** The same rows under headings; without it they show as one list that names each service. */
  groups?: ModelGroup[];
  /** Paid models the owner approved (`settings.providers.approvedPaidModels`). */
  approvedPaidModels?: readonly string[];
  /** Readiness shown on each group heading: the service's own state first, then this tab's. */
  availability?: Availability;
  selectedKey: string | null;
  highlight: string;
  onHighlight: (key: string) => void;
  /** Shown above the rows, e.g. setup steps for a provider that isn't ready. */
  notice?: ReactNode;
  /** Shown when the tab has no rows and nothing is searched. */
  empty?: string;
  isFavorite?: (row: ModelRow) => boolean;
  isHidden?: (row: ModelRow) => boolean;
  /** A model id the user added, not one the provider lists. */
  isCustom?: (row: ModelRow) => boolean;
  /** Blocked for this project by its data-use opt-in (#81): marked, and `onPick` refuses it. */
  isBlocked?: (row: ModelRow) => boolean;
  /** A trailing row that reveals (or hides again) the tab's hidden models. */
  hiddenToggle?: { count: number; shown: boolean; onToggle: () => void };
  onPick: (row: ModelRow) => void;
  /** Shows a star on each row to add or remove it from the favourites. */
  onToggleFavorite?: (row: ModelRow) => void;
  /** Shows an action on each row to hide it from the picker, or show it again. */
  onToggleHidden?: (row: ModelRow) => void;
  onFocusRail?: () => void;
  onFocusEffort?: () => void;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    const input = e.currentTarget;
    if (onFocusRail && e.key === "ArrowLeft" && !e.shiftKey && input.value.length === 0) {
      e.preventDefault();
      onFocusRail();
    } else if (
      onFocusEffort &&
      e.key === "ArrowRight" &&
      !e.shiftKey &&
      input.selectionStart === input.value.length
    ) {
      e.preventDefault();
      onFocusEffort();
    }
  };
  const renderRow = (row: ModelRow, service: boolean) => (
    <Row
      key={row.key}
      row={row}
      service={service}
      selected={row.key === selectedKey}
      highlighted={row.key === highlight}
      favorite={isFavorite?.(row) ?? false}
      hidden={isHidden?.(row) ?? false}
      custom={isCustom?.(row) ?? false}
      blocked={isBlocked?.(row) ?? false}
      approvedPaidModels={approvedPaidModels}
      onPick={onPick}
      onToggleFavorite={onToggleFavorite}
      onToggleHidden={onToggleHidden}
    />
  );
  return (
    <CommandPrimitive
      shouldFilter={false}
      disablePointerSelection={pinSelection}
      loop
      value={highlight}
      onValueChange={onHighlight}
      label="Models"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <CommandPrimitive.Input
          ref={inputRef}
          value={query}
          onValueChange={onQueryChange}
          onKeyDown={onKeyDown}
          placeholder="Search models…"
          aria-label="Search models"
          className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
      </div>
      <CommandPrimitive.List
        label="Models"
        className="min-h-0 flex-1 overflow-y-auto p-1.5 scroll-thin"
      >
        {notice}
        {rows.length === 0 && !hiddenToggle?.count ? (
          <CommandPrimitive.Empty className="px-3 py-6 text-center text-xs text-muted-foreground">
            {query ? `No models match "${query}"` : (empty ?? "No free models here right now.")}
          </CommandPrimitive.Empty>
        ) : groups ? (
          groups.map((group) => (
            <CommandPrimitive.Group
              key={group.id}
              heading={
                <span className="flex items-center gap-2">
                  {group.brand && (
                    <BrandMark brand={group.brand} label={group.title} className="size-4" />
                  )}
                  <span>{group.title}</span>
                  {availability && !availability.ready && (
                    <span className="text-3xs font-normal text-status-waiting">
                      {availability.reason}
                    </span>
                  )}
                  <span className="ml-auto font-normal tabular-nums">{group.rows.length}</span>
                </span>
              }
              className="border-border not-first:mt-2 not-first:border-t not-first:pt-2 [&_[cmdk-group-heading]]:sticky [&_[cmdk-group-heading]]:top-0 [&_[cmdk-group-heading]]:z-10 [&_[cmdk-group-heading]]:bg-popover [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
            >
              {group.rows.map((row) => renderRow(row, false))}
            </CommandPrimitive.Group>
          ))
        ) : (
          rows.map((row) => renderRow(row, true))
        )}
        {hiddenToggle && hiddenToggle.count > 0 && (
          <CommandPrimitive.Item
            value={HIDDEN_TOGGLE}
            onSelect={hiddenToggle.onToggle}
            aria-expanded={hiddenToggle.shown}
            className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs text-muted-foreground outline-none select-none hover:bg-accent/60 data-[selected=true]:bg-accent data-[selected=true]:text-foreground"
          >
            {hiddenToggle.shown ? (
              <EyeOff className="size-3.5" aria-hidden />
            ) : (
              <Eye className="size-3.5" aria-hidden />
            )}
            {hiddenToggle.shown
              ? "Hide hidden models again"
              : `Show ${hiddenToggle.count} hidden model${hiddenToggle.count === 1 ? "" : "s"}`}
          </CommandPrimitive.Item>
        )}
      </CommandPrimitive.List>
    </CommandPrimitive>
  );
}
