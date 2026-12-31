import type { UsageReport } from "@codeden/contracts";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  allUnreported,
  claudeApiCost,
  isApiEquivalent,
  money,
  percent,
  tokens,
  totalTokens,
  trend,
} from "./format";

function Tile({
  label,
  value,
  sub,
  delta,
  testId,
}: {
  label: string;
  value: string;
  sub: ReactNode;
  delta?: { text: string; up: boolean } | null;
  testId?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-baseline gap-2">
        <span data-testid={testId} className="truncate text-2xl font-semibold tabular-nums">
          {value}
        </span>
        {delta && (
          <span
            title="Compared with the previous period of the same length"
            className="inline-flex items-center text-2xs text-muted-foreground tabular-nums"
          >
            {delta.up ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
            {delta.text}
          </span>
        )}
      </div>
      <div className="mt-0.5 truncate text-2xs text-muted-foreground tabular-nums">{sub}</div>
    </div>
  );
}

/** Headline numbers for the range: spend, tokens, cache hit rate and averages. */
export function UsageTotals({ report }: { report: UsageReport }) {
  const t = report.totals;
  const p = report.previousTotals;
  const estimated = t.estimatedCostUsd > 0;
  const apiEquivalent = isApiEquivalent(report.billing) || t.notionalCostUsd > 0;
  const perDay = t.costUsd / Math.max(1, report.days.length);
  const notReported = allUnreported(t);
  const missing = t.unreportedTurns > 0 ? `${t.unreportedTurns} turns not reported` : null;
  // The price basis, plainly: what the providers reported, what was estimated from list
  // prices, and what nobody pays (free models at the price an API would charge).
  const estimatedShare =
    estimated && t.estimatedCostUsd < t.costUsd
      ? `${money(t.estimatedCostUsd)} of it estimated from list prices`
      : estimated
        ? "estimated from list prices"
        : null;
  const notionalShare =
    t.notionalCostUsd > 0 ? `${money(t.notionalCostUsd)} of it is free models at list price` : null;
  // A second basis, next to CodeDen's own: what the same tokens would have cost through the
  // Claude API, the reference the other tools' own "saved" figures are built on.
  const claudeBasis =
    !notReported && totalTokens(t) > 0 ? `${money(claudeApiCost(t))} at Claude API prices` : null;
  const spendSub = notReported
    ? `${t.turns} turns · not reported by the provider`
    : [`${money(perDay)} a day on average`, estimatedShare, notionalShare, claudeBasis, missing]
        .filter(Boolean)
        .join(" · ");
  const tokensSub = notReported
    ? `${t.turns} turns · not reported by the provider`
    : [
        `${tokens(t.inputTokens)} in · ${tokens(t.outputTokens)} out · ${tokens(t.cacheReadTokens)} cached`,
        missing,
      ]
        .filter(Boolean)
        .join(" · ");
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Tile
        testId="usage-total"
        label={apiEquivalent ? "API-equivalent cost" : "Spend"}
        value={notReported ? "Not reported" : money(t.costUsd, estimated)}
        delta={notReported ? null : trend(t.costUsd, p.costUsd)}
        sub={spendSub}
      />
      <Tile
        testId="usage-tokens"
        label="Tokens"
        value={notReported ? "Not reported" : tokens(totalTokens(t))}
        delta={notReported ? null : trend(totalTokens(t), totalTokens(p))}
        sub={tokensSub}
      />
      <Tile
        label="Cache hit rate"
        value={notReported ? "—" : percent(t.cacheHitRate)}
        sub={notReported ? "No usage reported" : `${tokens(t.cacheWriteTokens)} written to cache`}
      />
      <Tile
        label="Per session"
        value={
          report.averages.perSessionUsd === null
            ? "—"
            : money(report.averages.perSessionUsd, estimated)
        }
        sub={`${t.sessions.toLocaleString("en-US")} sessions · ${t.turns.toLocaleString("en-US")} turns`}
      />
      <Tile
        label="Per merged PR"
        value={
          report.averages.perMergedPrUsd === null ? "—" : money(report.averages.perMergedPrUsd)
        }
        sub={
          report.averages.mergedPrs > 0
            ? `${report.averages.mergedPrs} merged PRs`
            : "No merged PRs in range"
        }
      />
    </div>
  );
}

/** Notes under the totals when some turns could not be priced or reported no usage. */
export function UnpricedNote({ report, className }: { report: UsageReport; className?: string }) {
  const { unpricedTurns, unreportedTurns, estimatedTokenTurns } = report.totals;
  if (unpricedTurns === 0 && unreportedTurns === 0 && estimatedTokenTurns === 0) return null;
  return (
    <div className={cn("space-y-1 text-2xs text-muted-foreground", className)}>
      {unpricedTurns > 0 && (
        <p>
          {unpricedTurns} turns used models with no price and no reported cost; those tokens are
          counted but cost $0. Add a price under Prices.
        </p>
      )}
      {unreportedTurns > 0 && (
        <p>
          {unreportedTurns} turns reported no token usage or cost from their provider; they count in
          turns and sessions only.
        </p>
      )}
      {estimatedTokenTurns > 0 && (
        <p>
          {estimatedTokenTurns} turns' tokens are estimated from their transcript: their provider
          reports no token usage.
        </p>
      )}
    </div>
  );
}
