import type { UsageDimension, UsageReport, UsageSeries } from "@codeden/contracts";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { modelIdentity } from "@/lib/model-names";
import { useResolvedTheme } from "@/stores/theme";
import { allUnreported, axisMoney, longDay, money, shortDay, tokens } from "./format";
import { chartConfig, colorSlots, OTHER_COLOR, SERIES_COLORS, seriesVar } from "./palette";

export type ChartMetric = "cost" | "tokens";

export interface DrillTarget {
  day: string;
  dimension: UsageDimension;
  key: string;
  label: string;
}

type Row = { day: string } & Record<string, number | string>;

function nameOf(dimension: UsageDimension, label: string): string {
  if (dimension !== "model") return label;
  const { name, service } = modelIdentity(label);
  return service ? `${name} (${service.name})` : name;
}

/** One day has nothing to compare over time, so it is a single bar split by series. */
function DayBar({
  report,
  dimension,
  metric,
  onDrill,
}: {
  report: UsageReport;
  dimension: UsageDimension;
  metric: ChartMetric;
  onDrill?: (target: DrillTarget) => void;
}) {
  const theme = useResolvedTheme();
  const day = report.days[0] ?? "";
  const series = report.series[dimension];
  const slots = colorSlots(series.map((s) => s.key));
  const parts = series.map((s) => ({
    ...s,
    value: (metric === "cost" ? s.dailyCostUsd[0] : s.dailyTokens[0]) ?? 0,
    color: SERIES_COLORS[slots.get(s.key) ?? -1]?.[theme] ?? OTHER_COLOR[theme],
  }));
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const format = metric === "cost" ? (v: number) => money(v) : tokens;
  const notReported = total === 0 && series.some(allUnreported);
  return (
    <div className="px-1 pb-3" data-testid="daily-chart">
      <div className="mb-2.5 flex items-baseline gap-2">
        <span className="text-lg font-semibold tabular-nums">
          {notReported ? "Not reported" : format(total)}
        </span>
        <span className="text-xs text-muted-foreground">{longDay(day)}</span>
      </div>
      <div className="flex h-9 gap-0.5 overflow-hidden rounded-md">
        {parts
          .filter((p) => p.value > 0)
          .sort((a, b) => b.value - a.value)
          .map((p) => (
            <button
              key={p.key}
              type="button"
              title={`${nameOf(dimension, p.label)}: ${format(p.value)}`}
              aria-label={`${nameOf(dimension, p.label)}: ${format(p.value)}`}
              onClick={() => onDrill?.({ day, dimension, key: p.key, label: p.label })}
              className="min-w-1 basis-0 transition-[filter] hover:brightness-125 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
              style={{ flexGrow: p.value / total, background: p.color }}
            />
          ))}
      </div>
    </div>
  );
}

const DAY_ROWS = 15;

/** What ran on one day, biggest first: "Other" is opened up, and anything unused is left out. */
export function dayUsage(series: UsageSeries[], i: number, metric: ChartMetric) {
  const at = (s: { dailyCostUsd: number[]; dailyTokens: number[] }) =>
    (metric === "cost" ? s.dailyCostUsd[i] : s.dailyTokens[i]) ?? 0;
  return series
    .flatMap((s) => (s.members ?? [s]).map((m) => ({ label: m.label, key: s.key, value: at(m) })))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);
}

/**
 * Stacked bars per day for one dimension (cost or tokens). Clicking a segment drills into the
 * sessions behind it.
 */
export function DailyChart({
  report,
  dimension,
  metric,
  onDrill,
}: {
  report: UsageReport;
  dimension: UsageDimension;
  metric: ChartMetric;
  onDrill?: (target: DrillTarget) => void;
}) {
  const series = report.series[dimension];
  const config = chartConfig(series);
  const rows: Row[] = report.days.map((day, i) => {
    const row: Row = { day };
    series.forEach((s, j) => {
      row[seriesVar(j)] = metric === "cost" ? (s.dailyCostUsd[i] ?? 0) : (s.dailyTokens[i] ?? 0);
    });
    return row;
  });
  const format = metric === "cost" ? (v: number) => money(v) : (v: number) => tokens(v);
  const many = report.days.length > 31;
  const total = rows.reduce(
    (sum, row) => sum + series.reduce((n, _, j) => n + Number(row[seriesVar(j)]), 0),
    0,
  );

  if (total === 0) {
    return (
      <p className="py-10 text-center text-xs text-muted-foreground" data-testid="daily-chart">
        {metric === "cost" && series.some((s) => s.tokens > 0)
          ? "Nothing spent: every model used here was free. Switch to Tokens to see the work."
          : series.some(allUnreported)
            ? "No reported usage in this range."
            : "No usage in this range."}
      </p>
    );
  }
  if (report.days.length === 1) {
    return <DayBar report={report} dimension={dimension} metric={metric} onDrill={onDrill} />;
  }

  return (
    <ChartContainer
      config={config}
      className="aspect-auto h-72 w-full [&_*:focus]:outline-none"
      data-testid="daily-chart"
    >
      <BarChart
        data={rows}
        margin={{ top: 8, right: 4, left: 4, bottom: 0 }}
        barCategoryGap="18%"
        maxBarSize={56}
      >
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis
          dataKey="day"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={many ? 24 : 12}
          tickFormatter={(d: string) => shortDay(d)}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={52}
          tickFormatter={(v: number) => (metric === "cost" ? axisMoney(v) : tokens(v))}
        />
        <ChartTooltip
          cursor={{ fillOpacity: 0.5 }}
          content={({ active, payload }) => {
            const day = (payload?.[0]?.payload as Row | undefined)?.day;
            if (!active || !day) return null;
            const used = dayUsage(series, report.days.indexOf(day), metric);
            const hidden = used.length - DAY_ROWS;
            return (
              <div className="grid min-w-52 gap-1.5 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs shadow-xl">
                <div className="font-medium">{longDay(day)}</div>
                {used.length === 0 && <div className="text-muted-foreground">No usage</div>}
                {used.slice(0, DAY_ROWS).map((row) => (
                  <div key={`${row.key}:${row.label}`} className="flex w-full items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-[3px]"
                      style={{
                        background: `var(--color-${seriesVar(series.findIndex((s) => s.key === row.key))})`,
                      }}
                    />
                    <span className="text-muted-foreground">{nameOf(dimension, row.label)}</span>
                    <span className="ml-auto pl-3 font-mono font-medium text-foreground tabular-nums">
                      {format(row.value)}
                    </span>
                  </div>
                ))}
                {hidden > 0 && <div className="text-muted-foreground">and {hidden} more</div>}
              </div>
            );
          }}
        />
        {series.map((s, j) => (
          <Bar
            key={s.key}
            dataKey={seriesVar(j)}
            stackId="day"
            fill={`var(--color-${seriesVar(j)})`}
            stroke="var(--card)"
            strokeWidth={1}
            radius={j === series.length - 1 ? [4, 4, 0, 0] : 0}
            className={onDrill ? "cursor-pointer" : undefined}
            onClick={(entry: { payload?: Row }) => {
              const day = entry.payload?.day;
              if (day && onDrill) onDrill({ day, dimension, key: s.key, label: s.label });
            }}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}
