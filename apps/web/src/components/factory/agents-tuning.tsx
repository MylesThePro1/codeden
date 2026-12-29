import type {
  FactoryBuilderLabelRule,
  FactoryTuning,
  ModelSpeed,
  ProviderId,
  ProviderInfo,
  ReasoningEffort,
  ReviewerFallback,
  SetupCheck,
} from "@codeden/contracts";
import { Fragment, type ReactNode, useId } from "react";
import { ModelListEditor } from "@/components/common/model-list-editor";
import { DEFAULT_MODEL_ID } from "@/components/composer/model-picker/alias";
import { PickerFooterChoice } from "@/components/composer/model-picker/footer";
import {
  lowerFirst,
  providerAvailability,
  TOO_OLD,
} from "@/components/composer/model-picker/logic";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import { useApprovedPaidModels } from "@/components/composer/model-picker/use-model-settings";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSetupStatus, useSnapshotData } from "@/lib/queries";
import { factoryModelWarning } from "./model-warning";
import { FactoryGroup, FactoryRow, SELECT } from "./settings-rows";

/** The factory's agent knobs: who builds and who reviews, on which model and effort. */
export type AgentsDraft = Pick<
  FactoryTuning,
  | "builderProvider"
  | "builderModel"
  | "builderModels"
  | "builderEffort"
  | "builderSpeed"
  | "docsBuilderProvider"
  | "docsBuilderModel"
  | "docsBuilderEffort"
  | "docsBuilderSpeed"
  | "specProvider"
  | "specModel"
  | "specEffort"
  | "specSpeed"
  | "splitIssues"
  | "splitGuidance"
  | "builderLabelRules"
  | "labelClassifiers"
  | "reviewerProvider"
  | "reviewerModel"
  | "reviewerModels"
  | "reviewerEffort"
  | "reviewerSpeed"
  | "reviewerFallback"
>;

const FALLBACKS: Array<{ id: ReviewerFallback; label: string }> = [
  { id: "builder", label: "Use the builder's" },
  { id: "any", label: "Use any available" },
  { id: "wait", label: "Wait for it" },
];

/** What a review does while its chosen provider can't run, by `reviewerFallback`. */
const REVIEWS_MEANWHILE: Record<ReviewerFallback, string> = {
  builder: "reviews run on the builder's provider and model",
  any: "reviews run on any available provider",
  wait: "reviews wait",
};

/** How a chosen effort behaves, for the roles that have one. */
const EFFORT_NOTE =
  "Effort and speed apply only on the provider and model chosen here: work that falls back to another provider runs at that model's default, and a fallback model from the lists below runs at the highest effort it supports.";

/**
 * Builder, docs builder and reviewer provider, model and reasoning effort (§10.1), from the
 * runner's provider list, each in the same picker as a session's. `Automatic` keeps the defaults:
 * builders on the project's provider, reviewers on the builder's;
 * docs build like everything else until a docs builder is chosen. Providers that can't run (from
 * the setup checks) say why, and choosing one says what happens until it can.
 */
export function AgentsTuning({
  value,
  onChange,
  projectId,
}: {
  value: AgentsDraft;
  onChange: (next: AgentsDraft) => void;
  /** The project: providers with per-project models list its own. */
  projectId?: string;
}) {
  const id = useId();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  return (
    <FactoryGroup
      title="Agents"
      description="Who builds and who reviews. Automatic picks well for most projects."
      testId="agents-tuning"
    >
      <AgentPicker
        label="Builder"
        help="Fixes bugs and builds features."
        hint={`Automatic: the project's provider, else the default for coding agents in Settings. Automatic (measured): picks by task-routing rules and measured outcomes. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.builderProvider}
        model={value.builderModel}
        effort={value.builderEffort}
        speed={value.builderSpeed}
        autoDescription="Automatic: the project's provider"
        measuredDescription="Automatic (measured): pick by rules and measured outcomes"
        meanwhile="builders start on another available provider"
        onChange={(builderProvider, builderModel, builderEffort, builderSpeed) =>
          onChange({ ...value, builderProvider, builderModel, builderEffort, builderSpeed })
        }
      />
      <FactoryRow
        label="Builder fallback models"
        help="Tried in order when the builder's model is at its limit or unavailable."
        stacked
      >
        <ModelListEditor
          value={value.builderModels}
          onChange={(builderModels) => onChange({ ...value, builderModels })}
          providers={providers}
          emptyText="None: the provider's other models are tried first, then another provider."
        />
      </FactoryRow>
      <AgentPicker
        label="Docs builder"
        help="Writes docs changes. A cheaper model is often enough."
        hint={`Builds of docs items (READMEs, guides, comments). Same as builder: they build on the builder's provider, model and effort; with the builder on Automatic too, the default for documentation writers in Settings comes first. Feature and bug builds always use the builder's. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.docsBuilderProvider ?? ""}
        model={value.docsBuilderModel}
        effort={value.docsBuilderEffort}
        speed={value.docsBuilderSpeed}
        autoValue=""
        autoLabel="Same as builder"
        autoDescription="Same as builder"
        meanwhile="docs builds start on another available provider"
        onChange={(provider, docsBuilderModel, docsBuilderEffort, docsBuilderSpeed) =>
          onChange({
            ...value,
            docsBuilderProvider: provider || null,
            docsBuilderModel,
            docsBuilderEffort,
            docsBuilderSpeed,
          })
        }
      />
      <AgentPicker
        label="Specs by"
        help="Writes feature specs (the Analyze step)."
        hint={`Automatic: the builder's provider, model and effort. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.specProvider ?? "auto"}
        model={value.specModel}
        effort={value.specEffort}
        speed={value.specSpeed}
        autoDescription="Automatic: the builder's provider"
        meanwhile="spec writing starts on another available provider"
        onChange={(specProvider, specModel, specEffort, specSpeed) =>
          onChange({ ...value, specProvider, specModel, specEffort, specSpeed })
        }
      />
      <FactoryRow
        label="When to split mixed issues"
        help="Your rule for splitting, in your words. Only used when splitting is on (Basics)."
        hint="Given to the factory when it plans a split: which pieces are worth splitting out (for example UI and backend work when each has its own acceptance criteria) and what should stay one task (for example a form change that calls an existing API)."
        stacked
      >
        <Textarea
          value={value.splitGuidance}
          placeholder="Split UI and backend work when each has its own acceptance criteria; a form change on an existing API stays one task."
          onChange={(e) => onChange({ ...value, splitGuidance: e.target.value })}
          className="min-h-14 text-[12.5px]"
        />
      </FactoryRow>
      {value.labelClassifiers.map((c, i) => (
        <Fragment
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place by position and have no ids.
          key={i}
        >
          <FactoryRow
            label={i === 0 ? "Labels the factory applies" : "Label"}
            help={
              i === 0
                ? "A split child gets this label when its criterion is true of that child alone."
                : undefined
            }
            hint={
              i === 0
                ? "Judged per split child, never inherited from the parent issue: a backend piece does not get the ui label just because the parent mentions a screen. Leave this empty to label by hand."
                : undefined
            }
          >
            <div className="flex items-center gap-2">
              <Input
                value={c.label}
                placeholder="ui"
                aria-label="Label the factory applies"
                onChange={(e) =>
                  onChange({
                    ...value,
                    labelClassifiers: value.labelClassifiers.map((x, n) =>
                      n === i ? { ...x, label: e.target.value } : x,
                    ),
                  })
                }
                className="h-8 font-mono text-[12.5px]"
              />
              <RemoveButton
                label={`Remove label ${c.label || i + 1}`}
                onClick={() =>
                  onChange({
                    ...value,
                    labelClassifiers: value.labelClassifiers.filter((_, n) => n !== i),
                  })
                }
              />
            </div>
          </FactoryRow>
          <FactoryRow label="Criterion for this label" stacked>
            <Input
              value={c.criterion}
              placeholder="The primary deliverable changes what users see or how they interact."
              aria-label="Criterion for this label"
              onChange={(e) =>
                onChange({
                  ...value,
                  labelClassifiers: value.labelClassifiers.map((x, n) =>
                    n === i ? { ...x, criterion: e.target.value } : x,
                  ),
                })
              }
              className="h-8 text-[12.5px]"
            />
          </FactoryRow>
        </Fragment>
      ))}
      <FactoryRow
        label="Apply a label automatically"
        help="For split children, judged on the child alone."
      >
        <AddButton
          label="Add a label"
          disabled={value.labelClassifiers.length >= 20}
          onClick={() =>
            onChange({
              ...value,
              labelClassifiers: [...value.labelClassifiers, { label: "", criterion: "" }],
            })
          }
        />
      </FactoryRow>
      {value.builderLabelRules.map((rule, i) => (
        <Fragment
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place by position and have no ids.
          key={i}
        >
          <FactoryRow
            label={i === 0 ? "Builder for a label" : "Builder for another label"}
            help={
              i === 0
                ? "Work whose issue carries this label builds here. First matching rule wins."
                : undefined
            }
            hint={
              i === 0
                ? "Read from the issue's labels when the build starts, so correcting a label while work is queued changes who builds it. If the chosen builder can't run, the usual selection takes over."
                : undefined
            }
          >
            <div className="flex items-center gap-2">
              <Input
                value={rule.label}
                placeholder="ui"
                aria-label="Label routing to a builder"
                onChange={(e) =>
                  onChange({
                    ...value,
                    builderLabelRules: value.builderLabelRules.map((x, n) =>
                      n === i ? { ...x, label: e.target.value } : x,
                    ),
                  })
                }
                className="h-8 font-mono text-[12.5px]"
              />
              <RemoveButton
                label={`Remove the ${rule.label || "label"} rule`}
                onClick={() =>
                  onChange({
                    ...value,
                    builderLabelRules: value.builderLabelRules.filter((_, n) => n !== i),
                  })
                }
              />
            </div>
          </FactoryRow>
          <AgentPicker
            label={
              rule.label.trim() ? `Builder for “${rule.label.trim()}”` : "Builder for this label"
            }
            hint={`Work labelled “${rule.label.trim() || "…"}” builds on this provider and model. ${EFFORT_NOTE}`}
            projectId={projectId}
            provider={rule.provider}
            model={rule.model}
            effort={rule.effort}
            speed={rule.speed ?? null}
            autoValue="__rule__"
            autoLabel="Choose a builder"
            autoDescription="Choose a builder"
            meanwhile="its builds start on another available provider"
            onChange={(provider, model, effort, speed) => {
              if (provider === "__rule__" || provider === "auto") return;
              onChange({
                ...value,
                builderLabelRules: value.builderLabelRules.map((x, n) =>
                  n === i ? { ...x, provider: provider as ProviderId, model, effort, speed } : x,
                ),
              });
            }}
          />
        </Fragment>
      ))}
      <FactoryRow
        label="Route a label to a builder"
        help="For example ui work to a stronger model."
      >
        <AddButton
          label="Add a builder rule"
          disabled={value.builderLabelRules.length >= 20}
          onClick={() =>
            onChange({
              ...value,
              builderLabelRules: [
                ...value.builderLabelRules,
                {
                  label: "",
                  provider: (providers[0]?.id ?? "claude") as ProviderId,
                  model: null,
                  effort: null,
                } satisfies FactoryBuilderLabelRule,
              ],
            })
          }
        />
      </FactoryRow>
      <AgentPicker
        label="Reviewer"
        help="Checks each pull request in a session of its own."
        hint={`Automatic: the default for reviewers in Settings, else the agent that built the change. Automatic (measured): picks by task-routing rules and measured outcomes. If you have a second provider, choosing it here gives a more independent review. While it isn't signed in, is too old to run or is at its usage limit, the choice below counts. ${EFFORT_NOTE}`}
        projectId={projectId}
        provider={value.reviewerProvider}
        model={value.reviewerModel}
        effort={value.reviewerEffort}
        speed={value.reviewerSpeed}
        autoDescription="Automatic: your default for reviewers, or the agent that built the change"
        measuredDescription="Automatic (measured): pick by rules and measured outcomes"
        meanwhile={REVIEWS_MEANWHILE[value.reviewerFallback]}
        onChange={(reviewerProvider, reviewerModel, reviewerEffort, reviewerSpeed) =>
          onChange({ ...value, reviewerProvider, reviewerModel, reviewerEffort, reviewerSpeed })
        }
      />
      <FactoryRow
        label="Reviewer fallback models"
        help="Tried in order when the reviewer's model is at its limit or unavailable."
        stacked
      >
        <ModelListEditor
          value={value.reviewerModels}
          onChange={(reviewerModels) => onChange({ ...value, reviewerModels })}
          providers={providers}
          emptyText="None: the provider's other models are tried first, then the fallback below."
        />
      </FactoryRow>
      <FactoryRow
        label="If the reviewer can't run"
        htmlFor={`${id}-fb`}
        help="Its provider is signed out, at its limit or failing."
        hint="Unavailable means not installed, not signed in, at its usage limit, or failing to start. With no provider available at all, the review waits."
      >
        <select
          id={`${id}-fb`}
          className={SELECT}
          value={value.reviewerFallback}
          onChange={(e) =>
            onChange({ ...value, reviewerFallback: e.target.value as ReviewerFallback })
          }
        >
          {FALLBACKS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </FactoryRow>
    </FactoryGroup>
  );
}

/**
 * One agent role as a settings row with the session model picker: provider, model and, with
 * `effort`, reasoning effort in one control. `autoValue` (the role's default, "auto" or "") shows
 * as the picker's placeholder and is chosen again from its footer. A chosen provider that can't
 * run says why under the row, and what happens until it can.
 */
export function AgentPicker({
  label,
  help,
  hint,
  projectId,
  provider,
  model,
  effort,
  speed,
  autoValue = "auto",
  autoLabel = "Automatic",
  autoDescription,
  measuredDescription,
  meanwhile,
  mixed,
  note,
  onOpenSetup,
  onChange,
}: {
  label: string;
  help?: string;
  hint?: string;
  projectId?: string;
  provider: string;
  model: string | null;
  /** The reasoning effort (null: the model's default); left out, the picker offers none. */
  effort?: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /** The provider value that keeps the default ("auto"). */
  autoValue?: string;
  /** The picker's text while the default is chosen. */
  autoLabel?: string;
  /** The footer choice that goes back to the default. */
  autoDescription: string;
  /** Second automatic option: pick by measured outcomes (factory builder/reviewer). */
  measuredDescription?: string;
  /** What happens while the chosen provider can't run, e.g. "reviews wait". */
  meanwhile: string;
  /** Shown instead of a choice when the row stands for several that differ. */
  mixed?: string;
  /** Under the row, instead of why the chosen provider can't run; null: nothing. */
  note?: ReactNode;
  /** Instead of going to the setup page, for an agent that isn't signed in. */
  onOpenSetup?: () => void;
  onChange: (
    provider: string,
    model: string | null,
    effort: ReasoningEffort | null,
    speed: ModelSpeed | null,
  ) => void;
}) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const custom = useSnapshotData((s) => s.settings.models.custom, {});
  const approvedPaidModels = useApprovedPaidModels();
  const checks = useSetupStatus({ staleTime: 60_000 }).data?.checks;
  const chosen = providers.find((p) => p.id === provider);
  const auto = provider === autoValue && !mixed;
  const measured = provider === "measured" && !mixed;
  const modelWarning =
    auto || measured
      ? null
      : factoryModelWarning(
          chosen,
          model,
          (custom[provider] ?? []).map((m) => m.id),
          approvedPaidModels,
        );
  return (
    <FactoryRow
      label={label}
      help={help}
      hint={hint}
      fit
      note={
        note === undefined ? (
          <>
            <ProviderNote provider={chosen} checks={checks} meanwhile={meanwhile} />
            {modelWarning && <span className="block text-status-waiting">{modelWarning}</span>}
          </>
        ) : (
          note
        )
      }
    >
      <ModelPicker
        providers={providers}
        projectId={projectId}
        onOpenSetup={onOpenSetup}
        align="end"
        effort={effort !== undefined}
        placeholder={mixed ?? (measured ? "Automatic (measured)" : autoLabel)}
        value={
          auto || measured || mixed
            ? null
            : { provider, model, effort: effort ?? null, speed: speed ?? null }
        }
        onChange={(next) =>
          onChange(
            next.provider,
            next.model === DEFAULT_MODEL_ID ? null : next.model,
            effort === undefined ? null : next.effort,
            next.speed ?? null,
          )
        }
        footer={(close) => (
          <>
            <PickerFooterChoice
              active={auto}
              onClick={() => {
                onChange(autoValue, null, null, null);
                close();
              }}
            >
              {autoDescription}
            </PickerFooterChoice>
            {measuredDescription ? (
              <PickerFooterChoice
                active={measured}
                onClick={() => {
                  onChange("measured", null, null, null);
                  close();
                }}
              >
                {measuredDescription}
              </PickerFooterChoice>
            ) : null}
          </>
        )}
      />
    </FactoryRow>
  );
}

/** A small text button that takes one label rule or classifier out of the list. */
function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="shrink-0 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
    >
      Remove
    </button>
  );
}

/** A small text button that adds one label rule or classifier to the list. */
function AddButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-md border border-border px-2 py-1 text-[12px] transition-colors hover:bg-muted disabled:opacity-50"
    >
      {label}
    </button>
  );
}

/** Why a chosen provider can't run, and what happens until it can; nothing when it can. */
function ProviderNote({
  provider,
  checks,
  meanwhile,
}: {
  provider: ProviderInfo | undefined;
  checks: readonly SetupCheck[] | undefined;
  meanwhile: string;
}): ReactNode {
  const availability = provider ? providerAvailability(provider.id, checks) : null;
  if (!provider || !availability || availability.ready) return null;
  // A CLI too old says which version it needs: "Antigravity CLI 1.5.20 is too old (needs 1.5.30+)".
  const why =
    availability.reason === TOO_OLD && availability.detail
      ? availability.detail
      : `${provider.displayName}: ${lowerFirst(availability.reason ?? "Not ready")}`;
  return (
    <span className="text-status-waiting">
      {why}
      {availability.command && (
        <>
          {" "}
          (run <code className="rounded bg-muted px-1 font-mono">{availability.command}</code>)
        </>
      )}
      . Until it can run, {meanwhile}.
    </span>
  );
}
