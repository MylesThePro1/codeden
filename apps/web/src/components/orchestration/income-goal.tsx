import type { IncomeGoalProgress, IncomePeriod } from "@codeden/contracts";
import { incomePeriodPhrase } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleHelp, Loader2, Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClient } from "@/lib/api";
import { ago, clockTime, until } from "@/lib/format";
import { cn } from "@/lib/utils";

const PERIODS: { value: IncomePeriod; label: string }[] = [
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

/** An amount in the owner's currency: a 3-letter code formats as currency, anything else prefixes. */
function money(amount: number, currency: string | null): string {
  const code = currency?.trim() ?? "";
  const number = new Intl.NumberFormat([], { maximumFractionDigits: 2 }).format(amount);
  if (/^[A-Za-z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat([], {
        style: "currency",
        currency: code.toUpperCase(),
        maximumFractionDigits: 2,
      }).format(amount);
    } catch {
      return `${code.toUpperCase()} ${number}`;
    }
  }
  return code ? `${code} ${number}` : number;
}

function amount(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Control page income goal (#37): progress toward the owner's number from the value they
 * paste. A missing or stale figure reads as unknown — never as zero or on-goal — and names
 * its source and when it was pasted. Only the owner edits it; there is no live source.
 */
export function IncomeGoalPanel() {
  const client = useClient();
  const queryClient = useQueryClient();
  const goal = useQuery({
    queryKey: ["income-goal"],
    queryFn: () => client.orchestration.incomeGoal(),
    // A figure can go stale while the page sits open; re-judge it regularly.
    refetchInterval: 30_000,
  });
  const progress = goal.data;

  const [goalText, setGoalText] = useState("");
  const [period, setPeriod] = useState<IncomePeriod>("monthly");
  const [currency, setCurrency] = useState("USD");
  const [figureText, setFigureText] = useState("");
  const [sourceLabel, setSourceLabel] = useState("Manual entry");
  const seeded = useRef(false);
  useEffect(() => {
    if (!progress || seeded.current) return;
    seeded.current = true;
    setGoalText(progress.goalAmount === null ? "" : String(progress.goalAmount));
    setPeriod(progress.period);
    setCurrency(progress.currency ?? "USD");
    setFigureText(progress.currentAmount === null ? "" : String(progress.currentAmount));
    setSourceLabel(progress.sourceLabel ?? "Manual entry");
  }, [progress]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["income-goal"] });
  const onError = (what: string) => (e: Error) =>
    toast.error(`Could not ${what}`, { description: e.message });

  const saveGoal = useMutation({
    mutationFn: () => {
      const value = amount(goalText);
      if (value === null || value === 0) throw new Error("Enter a goal amount above zero");
      if (!currency.trim()) throw new Error("Enter a currency, such as USD");
      return client.orchestration.setIncomeGoal({
        goalAmount: value,
        period,
        currency: currency.trim(),
      });
    },
    onSuccess: invalidate,
    onError: onError("save the goal"),
  });
  const saveFigure = useMutation({
    mutationFn: () => {
      const value = amount(figureText);
      if (value === null) throw new Error("Enter the current value from your source");
      return client.orchestration.updateIncomeFigure({
        currentAmount: value,
        sourceLabel: sourceLabel.trim() || "Manual entry",
      });
    },
    onSuccess: invalidate,
    onError: onError("save the figure"),
  });
  const clearFigure = useMutation({
    mutationFn: () => client.orchestration.clearIncomeFigure(),
    onSuccess: () => {
      setFigureText("");
      void invalidate();
    },
    onError: onError("clear the figure"),
  });
  const clearGoal = useMutation({
    mutationFn: () => client.orchestration.clearIncomeGoal(),
    onSuccess: () => {
      setGoalText("");
      setFigureText("");
      void invalidate();
    },
    onError: onError("clear the goal"),
  });
  const busy =
    saveGoal.isPending || saveFigure.isPending || clearFigure.isPending || clearGoal.isPending;

  return (
    <section className="rounded-xl border border-border bg-card/40 p-3" aria-label="Income goal">
      <div className="flex items-center gap-2">
        <Target className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-medium">Income goal</h2>
        {progress && progress.goalAmount !== null && (
          <span className="text-xs text-muted-foreground">
            {money(progress.goalAmount, progress.currency)} {incomePeriodPhrase(progress.period)}
          </span>
        )}
      </div>

      {goal.isPending ? (
        <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Loading…
        </p>
      ) : goal.isError ? (
        <p className="mt-2 text-xs text-destructive">{goal.error.message}</p>
      ) : progress ? (
        <>
          <GoalReadout progress={progress} />
          {progress.state !== "unset" && (
            <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="income-figure" className="text-xs font-medium">
                    Current figure from your source
                  </label>
                  <Input
                    id="income-figure"
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    value={figureText}
                    onChange={(e) => setFigureText(e.target.value)}
                    placeholder="Paste the current value"
                    className="mt-1 w-44"
                  />
                </div>
                <div>
                  <label htmlFor="income-source" className="text-xs font-medium">
                    Source name
                  </label>
                  <Input
                    id="income-source"
                    value={sourceLabel}
                    onChange={(e) => setSourceLabel(e.target.value)}
                    placeholder="Manual entry"
                    className="mt-1 w-44"
                  />
                </div>
                <Button size="sm" onClick={() => saveFigure.mutate()} disabled={busy}>
                  {saveFigure.isPending && <Loader2 className="animate-spin" />}
                  Save figure
                </Button>
                {(progress.currentAmount !== null || progress.updatedAt !== null) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => clearFigure.mutate()}
                    disabled={busy}
                  >
                    Clear figure
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Manual entry only: paste the number your source shows. CodeDen never looks it up or
                fills it in.
              </p>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border/60 pt-3">
            <div>
              <label htmlFor="income-goal-amount" className="text-xs font-medium">
                Goal amount
              </label>
              <Input
                id="income-goal-amount"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={goalText}
                onChange={(e) => setGoalText(e.target.value)}
                placeholder="e.g. 5000"
                className="mt-1 w-36"
              />
            </div>
            <div>
              <label htmlFor="income-period" className="text-xs font-medium">
                Period
              </label>
              <Select value={period} onValueChange={(v) => setPeriod(v as IncomePeriod)}>
                <SelectTrigger id="income-period" size="sm" className="mt-1 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERIODS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label htmlFor="income-currency" className="text-xs font-medium">
                Currency
              </label>
              <Input
                id="income-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                placeholder="USD"
                className="mt-1 w-24"
              />
            </div>
            <Button size="sm" onClick={() => saveGoal.mutate()} disabled={busy}>
              {saveGoal.isPending && <Loader2 className="animate-spin" />}
              Save goal
            </Button>
            {progress.state !== "unset" && (
              <Button size="sm" variant="ghost" onClick={() => clearGoal.mutate()} disabled={busy}>
                Clear goal
              </Button>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}

/** Current vs goal, or an honest unknown. The stale amount is never shown as current. */
function GoalReadout({ progress }: { progress: IncomeGoalProgress }) {
  if (progress.state === "unset") {
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        No goal yet. Set the amount you are working toward below, then paste your source&apos;s
        current value whenever it changes.
      </p>
    );
  }
  const goalText = `${money(progress.goalAmount ?? 0, progress.currency)} ${incomePeriodPhrase(progress.period)}`;
  if (progress.state === "unknown") {
    return (
      <div className="mt-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <CircleHelp className="size-4 text-status-waiting" />
          Progress unknown — {goalText}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {progress.unknownReason === "stale" ? (
            <>
              The last figure is stale
              {progress.sourceLabel ? ` (source: ${progress.sourceLabel}` : ""}
              {progress.updatedAt
                ? `${progress.sourceLabel ? ", " : " ("}updated ${ago(progress.updatedAt)}, ${clockTime(progress.updatedAt)})`
                : progress.sourceLabel
                  ? ")"
                  : ""}
              . Figures stay current for one period; paste a fresh value to show progress again.
              Until then it reads as unknown, not zero.
            </>
          ) : (
            "No figure pasted yet. Paste your source's current value below and progress will show here; until then it reads as unknown, not zero."
          )}
        </p>
      </div>
    );
  }
  const current = progress.currentAmount ?? 0;
  const percent = progress.percentComplete ?? 0;
  return (
    <div className="mt-2">
      <p className="text-sm">
        <span className="text-base font-semibold">{money(current, progress.currency)}</span>{" "}
        <span className="text-muted-foreground">of {goalText}</span>
      </p>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuenow={Math.round(Math.min(percent, 100))}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Progress toward the goal"
      >
        <div
          className={cn("h-full rounded-full", progress.reached ? "bg-status-idle" : "bg-primary")}
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {progress.reached
          ? `Goal reached — ${money(current - (progress.goalAmount ?? 0), progress.currency)} over the goal.`
          : `${money(progress.remainingAmount ?? 0, progress.currency)} to go.`}{" "}
        {Math.round(percent)}% of the goal.
        {progress.sourceLabel && <> Source: {progress.sourceLabel}.</>}
        {progress.updatedAt && (
          <>
            {" "}
            Updated {ago(progress.updatedAt)} ({clockTime(progress.updatedAt)})
            {progress.freshUntil ? `, current until ${until(progress.freshUntil)}` : ""}.
          </>
        )}
      </p>
    </div>
  );
}
