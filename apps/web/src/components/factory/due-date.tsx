import { DUE_SOON_MS, dueState, type FactoryItem, isFactoryDoneStage } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { factoryKeys } from "@/lib/factory";
import { cn } from "@/lib/utils";

/** The due date as the cards show it: "15 Jan". */
function dueDay(dueAt: string): string {
  return new Date(dueAt).toLocaleDateString([], { day: "numeric", month: "short" });
}

/** The due date with its time: "15 Jan, 17:00". */
function dueWhen(dueAt: string): string {
  return new Date(dueAt).toLocaleString([], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * A work item's due date on a Factory view card (#31): the date itself, "Due soon" within the
 * 24-hour warning window, and "Overdue" past it. Nothing when the item carries no due date, or
 * (finished work) it never reads due soon or overdue.
 */
export function DuePill({
  dueAt,
  now,
  finished = false,
}: {
  dueAt: string | null;
  now: number;
  /** The item finished: the date shows neutrally. */
  finished?: boolean;
}) {
  if (!dueAt) return null;
  const state = finished ? "scheduled" : dueState(dueAt, now);
  return (
    <span
      title={`Due ${dueWhen(dueAt)}`}
      data-testid="factory-view-card-due"
      data-due-state={state ?? undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 text-[10px] leading-4",
        state === "overdue" && "border-status-failed/40 text-status-failed",
        state === "due_soon" && "border-status-waiting/40 text-status-waiting",
        state === "scheduled" && "border-border text-muted-foreground",
      )}
    >
      <CalendarClock className="size-2.5" aria-hidden />
      {state === "overdue" ? "Overdue" : state === "due_soon" ? "Due soon" : "Due"} ·{" "}
      {dueDay(dueAt)}
    </span>
  );
}

/** `dueAt` as a `datetime-local` input's value (local time), or "" when there is none. */
function localInput(dueAt: string | null): string {
  if (!dueAt || Number.isNaN(Date.parse(dueAt))) return "";
  const d = new Date(dueAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The due date on an item's detail surface (#31): where it stands (due soon / overdue, or just
 * the date), the 24-hour warning threshold stated, and the owner's control to set or clear it.
 * Setting it queues the work ahead by the factory's normal queue rules; the tick warns once.
 */
export function DueDateEditor({ projectId, item }: { projectId: string; item: FactoryItem }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(() => localInput(item.dueAt));
  useEffect(() => setValue(localInput(item.dueAt)), [item.dueAt]);
  const state = isFactoryDoneStage(item.stage) ? "scheduled" : dueState(item.dueAt);
  const warnHours = DUE_SOON_MS / 3_600_000;
  const setDue = useMutation({
    mutationFn: (dueAt: string | null) => client.factory.setDue(projectId, item.id, { dueAt }),
    onSuccess: (_saved, dueAt) => {
      toast.success(dueAt === null ? "Due date cleared" : "Due date saved");
      void queryClient.invalidateQueries({ queryKey: factoryKeys.all });
    },
    onError: (e: Error) => toast.error("Couldn't save the due date", { description: e.message }),
  });
  // An unparseable input value is an Invalid Date object (truthy), so guard on its time, not
  // its presence: Save stays disabled instead of throwing in `toISOString()`.
  const parsed = value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null;
  const dirty = value !== localInput(item.dueAt);
  return (
    <div className="space-y-1.5" data-testid="item-due-date">
      <p className="flex items-baseline justify-between gap-3 text-xs">
        <span className="shrink-0 text-muted-foreground">Due</span>
        <span
          className={cn(
            "min-w-0 truncate text-right",
            state === "overdue" && "font-medium text-status-failed",
            state === "due_soon" && "font-medium text-status-waiting",
          )}
          data-due-state={state ?? undefined}
        >
          {item.dueAt
            ? `${state === "overdue" ? "Overdue" : state === "due_soon" ? "Due soon" : "Due"} · ${dueWhen(item.dueAt)}`
            : "—"}
        </span>
      </p>
      <Input
        type="datetime-local"
        aria-label="Due date"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="flex items-center gap-1.5">
        <Button
          size="xs"
          disabled={setDue.isPending || !parsed || !dirty}
          onClick={() => parsed && setDue.mutate(parsed.toISOString())}
        >
          Save due date
        </Button>
        {item.dueAt && (
          <Button
            size="xs"
            variant="ghost"
            disabled={setDue.isPending}
            onClick={() => setDue.mutate(null)}
          >
            Clear
          </Button>
        )}
      </div>
      <p className="text-3xs text-muted-foreground">
        Warns {warnHours} hours before due ({DUE_SOON_MS / 86_400_000} day). Due-soon work moves
        ahead in its queue tier.
      </p>
    </div>
  );
}
