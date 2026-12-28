import type { UsageDimension, UsageReport } from "@codeden/contracts";
import { BrandMark, ProviderMark } from "@/components/common/bits";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { modelIdentity } from "@/lib/model-names";
import { useResolvedTheme } from "@/stores/theme";
import type { ChartMetric } from "./daily-chart";
import { allUnreported, money, percent, tokens } from "./format";
import { colorSlots, OTHER_COLOR, SERIES_COLORS } from "./palette";

export const DIMENSION_LABELS: Record<UsageDimension, string> = {
  provider: "Provider",
  model: "Model",
  project: "Project",
  role: "Role",
  source: "Started by",
};

/** A table of one dimension's values with their share of the measure; rows can narrow the report. */
export function BreakdownTable({
  report,
  dimension,
  metric,
  onPick,
}: {
  report: UsageReport;
  dimension: UsageDimension;
  metric: ChartMetric;
  onPick?: (key: string) => void;
}) {
  const theme = useResolvedTheme();
  const series = report.series[dimension];
  const amountOf = (s: { costUsd: number; tokens: number }) =>
    metric === "cost" ? s.costUsd : s.tokens;
  const total = series.reduce((sum, s) => sum + amountOf(s), 0);
  // Free models only: a column of $0.00 says nothing next to the tokens.
  const showCost = metric === "cost" || series.some((s) => s.costUsd > 0);
  const rows = [...series].sort((a, b) => amountOf(b) - amountOf(a));
  const slots = colorSlots(rows.map((s) => s.key));
  if (series.length === 0) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">No usage in this range.</p>
    );
  }
  return (
    <Table className="text-xs">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="h-8 text-2xs">{DIMENSION_LABELS[dimension]}</TableHead>
          <TableHead className="h-8 w-[28%] text-2xs">
            {metric === "cost" ? "Share of spend" : "Share of tokens"}
          </TableHead>
          {showCost && <TableHead className="h-8 text-right text-2xs">Cost</TableHead>}
          <TableHead className="h-8 text-right text-2xs">Input</TableHead>
          <TableHead className="h-8 text-right text-2xs">Cached</TableHead>
          <TableHead className="h-8 text-right text-2xs">Output</TableHead>
          <TableHead className="h-8 text-right text-2xs">Tokens</TableHead>
          <TableHead className="h-8 text-right text-2xs">Turns</TableHead>
          <TableHead className="h-8 text-right text-2xs">Sessions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((s) => {
          const identity = dimension === "model" ? modelIdentity(s.label) : null;
          const name = identity?.name ?? s.label;
          const slot = slots.get(s.key);
          const color =
            s.key === "__other" || slot === undefined
              ? OTHER_COLOR[theme]
              : (SERIES_COLORS[slot]?.[theme] ?? OTHER_COLOR[theme]);
          const share = total > 0 ? amountOf(s) / total : 0;
          const pickable = Boolean(onPick) && s.key !== "__other" && s.key !== "";
          const notReported = allUnreported(s);
          return (
            <TableRow
              key={s.key}
              className={pickable ? "cursor-pointer" : undefined}
              onClick={pickable ? () => onPick?.(s.key) : undefined}
              title={pickable ? `Show only ${s.label}` : s.label}
            >
              <TableCell className="max-w-72 py-2">
                <span className="flex items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} />
                  {dimension === "provider" && s.key !== "__other" && (
                    <ProviderMark provider={s.key} className="size-3.5 text-[8px]" />
                  )}
                  {identity?.mark && (
                    <BrandMark
                      brand={identity.mark.id}
                      label={identity.mark.name}
                      className="size-3.5"
                    />
                  )}
                  <span className="truncate font-medium">{name}</span>
                  {identity?.date && (
                    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                      {identity.date}
                    </span>
                  )}
                </span>
              </TableCell>
              <TableCell className="py-2">
                <span className="flex items-center gap-2">
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: `${Math.max(share * 100, share > 0 ? 1.5 : 0)}%`,
                        background: color,
                      }}
                    />
                  </span>
                  <span className="w-9 text-right text-muted-foreground tabular-nums">
                    {notReported ? "—" : percent(share)}
                  </span>
                </span>
              </TableCell>
              {showCost && (
                <TableCell className="py-2 text-right font-mono tabular-nums">
                  {notReported ? "Not reported" : money(s.costUsd, s.estimatedCostUsd > 0)}
                </TableCell>
              )}
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {notReported ? "—" : tokens(s.inputTokens ?? 0)}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {notReported ? "—" : tokens((s.cacheReadTokens ?? 0) + (s.cacheWriteTokens ?? 0))}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {notReported ? "—" : tokens(s.outputTokens ?? 0)}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {notReported ? (
                  "Not reported"
                ) : (
                  <>
                    {tokens(s.tokens)}
                    {s.estimatedTokenTurns > 0 && (
                      <span
                        className="ml-1 text-2xs opacity-70"
                        title="Estimated from the transcript: the provider reports no token usage"
                      >
                        estimated
                      </span>
                    )}
                  </>
                )}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {s.turns.toLocaleString("en-US")}
              </TableCell>
              <TableCell className="py-2 text-right text-muted-foreground tabular-nums">
                {s.sessions.toLocaleString("en-US")}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
