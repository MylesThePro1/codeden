import type { InboxItem } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, SectionHeading } from "@/components/common/bits";
import { Segmented } from "@/components/common/segmented";
import { DismissView, useBulkDismiss } from "@/components/inbox/bulk-dismiss";
import { FactoryQuestionCard } from "@/components/inbox/factory-question-card";
import { FOCUSED_ENTRY, InboxEntry, inboxEntryId } from "@/components/inbox/inbox-entry";
import { pickable, SelectBar, useInboxSelection } from "@/components/inbox/select-bar";
import { ConflictCard } from "@/components/project/conflict-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { type MessageKey, useT } from "@/lib/i18n";
import {
  FACTORY_QUESTIONS,
  groupFactoryQuestions,
  groupInbox,
  type InboxFilter,
  inboxCounts,
  splitForDismiss,
} from "@/lib/inbox";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { PageHeader } from "./page-header";

const NO_ITEMS: InboxItem[] = [];

/** The filters conflicts are listed and counted under (`inboxCounts`). */
const conflictFilters: ReadonlySet<InboxFilter> = new Set(["all", "asks"]);

const FILTERS: { id: InboxFilter; labelKey: MessageKey }[] = [
  { id: "all", labelKey: "inbox.filter.all" },
  { id: "asks", labelKey: "inbox.filter.asks" },
  { id: "reviews", labelKey: "inbox.filter.reviews" },
  { id: "problems", labelKey: "inbox.filter.problems" },
];

const failedRuns = (t: ReturnType<typeof useT>, n: number) =>
  t(n === 1 ? "inbox.failedRun" : "inbox.failedRuns", { count: n });

/**
 * Bulk clean-up of the failed runs group (§11.1): dismiss the ones that don't wait on you at
 * once, with Undo. Shown while at least two would go.
 */
function DismissFailedRuns({ items }: { items: InboxItem[] }) {
  const t = useT();
  const dismiss = useBulkDismiss((n) => failedRuns(t, n));
  const notices = splitForDismiss(items).dismiss;
  if (notices.length < 2) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-muted-foreground"
      onClick={() => dismiss.mutate(notices)}
      disabled={dismiss.isPending}
    >
      {t("inbox.dismissAll")}
    </Button>
  );
}

/** Placeholder rows while the inbox loads: never a count or "all caught up" before it has. */
function InboxLoading() {
  const t = useT();
  return (
    <div role="status" aria-label={t("inbox.loadingInbox")} aria-busy className="space-y-5">
      <Skeleton className="h-3 w-28" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}

/**
 * Inbox (§11.1): everything waiting on you, answerable in place. `focusItemId` (a toast's Open)
 * scrolls that item into view and highlights it.
 */
export function InboxPage({ focusItemId }: { focusItemId?: string }) {
  const t = useT();
  const client = useClient();
  // Not `useSnapshotData`: its empty fallback would read as "nothing waiting" until the snapshot
  // arrives (a direct load, a deep link, a slow connection), so loading is told apart (#400).
  const { data: snapshot } = useSnapshot();
  const loaded = snapshot !== undefined;
  const items = snapshot?.inbox ?? NO_ITEMS;
  const [filter, setFilter] = useState<InboxFilter>("all");
  const conflicts = useQuery({ queryKey: ["conflicts"], queryFn: () => client.listConflicts() });
  const conflictList = conflicts.data ?? [];
  const groups = groupInbox(items, filter);
  const counts = inboxCounts(items, conflictList.length);
  const resolved = items.filter((i) => i.status !== "open").slice(0, 5);
  // Conflicts count under All and Needs an answer: there, nothing is listed and no count shown
  // until they're known, so the header, the tabs and the list agree.
  const countKnown = (f: InboxFilter) => loaded && !(conflictFilters.has(f) && conflicts.isPending);
  const conflictsShown = conflictFilters.has(filter);
  const showConflicts = conflictsShown && conflictList.length > 0;
  const nothingListed = groups.length === 0 && !showConflicts;
  const body =
    !loaded || (nothingListed && conflictsShown && conflicts.isPending)
      ? "loading"
      : !nothingListed
        ? "list"
        : conflictsShown && conflicts.isError
          ? "conflicts-error"
          : "empty";

  // A toast's Open: show every item, then scroll once the target has actually rendered, from
  // the snapshot or (a conflict, whose record id is its inbox item id) the conflicts query.
  // Conflicts and groups are on screen only in the list body: conflicts that load before the
  // snapshot sit behind the loading rows, and count once the list replaces them.
  useEffect(() => {
    if (focusItemId) setFilter("all");
  }, [focusItemId]);
  const focusRendered =
    focusItemId !== undefined &&
    [
      ...(body === "list" && showConflicts ? conflictList.map((c) => c.id) : []),
      ...(body === "list" ? groups.flatMap((g) => g.items.map((i) => i.id)) : []),
      ...resolved.map((i) => i.id),
    ].includes(focusItemId);
  useEffect(() => {
    if (!focusItemId || !focusRendered) return;
    const frame = requestAnimationFrame(() =>
      document
        .getElementById(inboxEntryId(focusItemId))
        ?.scrollIntoView({ block: "center", behavior: "smooth" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [focusItemId, focusRendered]);

  // "Dismiss N" acts on what the view lists: the active tab's groups. Its conflicts stay.
  const viewItems = body === "list" ? groups.flatMap((g) => g.items) : NO_ITEMS;
  const viewConflicts =
    body === "list" && showConflicts
      ? conflictList.map((c) => ({ id: c.id, title: `Already running: ${c.request.purpose}` }))
      : [];
  const selection = useInboxSelection(viewItems);
  const selectFor = (item: InboxItem) =>
    selection.selecting
      ? {
          checked: selection.picked.has(item.id),
          disabled: !pickable(item),
          onChange: (on: boolean) => selection.toggle(item.id, on),
        }
      : undefined;

  return (
    <>
      <PageHeader
<<<<<<< HEAD
        icon={<Inbox />}
        title={t("inbox.title")}
        meta={countKnown("all") ? t("inbox.waiting", { count: counts.all }) : t("common.loading")}
||||||| edf40d528
        icon={<Inbox />}
        title="Inbox"
        meta={countKnown("all") ? `${counts.all} waiting on you` : "Loading…"}
=======
        title="Inbox"
        meta={countKnown("all") ? `${counts.all} waiting on you` : "Loading…"}
>>>>>>> upstream/main
        actions={
          <>
            <SelectBar selection={selection} view={viewItems} />
            {!selection.selecting && <DismissView items={viewItems} alsoStaying={viewConflicts} />}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 sm:py-6">
<<<<<<< HEAD
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 text-[13px] sm:flex sm:w-fit sm:flex-wrap">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                aria-pressed={filter === f.id}
                className={cn(
                  "flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11",
                  filter === f.id && "bg-card font-medium text-foreground shadow-xs",
                )}
              >
                {t(f.labelKey)}
                {countKnown(f.id) && (
                  <span className="text-3xs tabular-nums opacity-70">{counts[f.id]}</span>
                )}
              </button>
            ))}
          </div>
||||||| edf40d528
          <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 text-[13px] sm:flex sm:w-fit sm:flex-wrap">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                aria-pressed={filter === f.id}
                className={cn(
                  "flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11",
                  filter === f.id && "bg-card font-medium text-foreground shadow-xs",
                )}
              >
                {f.label}
                {countKnown(f.id) && (
                  <span className="text-3xs tabular-nums opacity-70">{counts[f.id]}</span>
                )}
              </button>
            ))}
          </div>
=======
          <Segmented
            label="Show"
            className="mb-7"
            value={filter}
            onChange={setFilter}
            segments={FILTERS.map((f) => (countKnown(f.id) ? { ...f, count: counts[f.id] } : f))}
          />
>>>>>>> upstream/main

          {body === "loading" ? (
            <InboxLoading />
          ) : body === "conflicts-error" ? (
            <EmptyState
              icon={<AlertTriangle />}
              title={t("inbox.conflictsError")}
              className="py-24"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void conflicts.refetch()}
                  disabled={conflicts.isFetching}
                >
                  {t("common.retry")}
                </Button>
              }
            >
              {conflicts.error?.message}
            </EmptyState>
          ) : body === "empty" ? (
            <EmptyState icon={<CheckCheck />} title={t("inbox.caughtUp")} className="py-24">
              {t("inbox.caughtUpHint")}
            </EmptyState>
          ) : (
            <div className="space-y-9">
              {showConflicts && (
                <section>
<<<<<<< HEAD
                  <SectionLabel className="mb-3">
                    {t("inbox.conflicts", { count: conflictList.length })}
                  </SectionLabel>
||||||| edf40d528
                  <SectionLabel className="mb-3">Conflicts · {conflictList.length}</SectionLabel>
=======
                  <SectionHeading className="mb-2" count={conflictList.length}>
                    Already running
                  </SectionHeading>
>>>>>>> upstream/main
                  <div className="space-y-4">
                    {conflictList.map((c) => (
                      <div
                        key={c.id}
                        id={inboxEntryId(c.id)}
                        className={cn(c.id === focusItemId && FOCUSED_ENTRY)}
                        data-focused={c.id === focusItemId || undefined}
                      >
                        <ConflictCard conflict={c} />
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {groups.map((g) => (
                <section key={g.id}>
                  <SectionHeading
                    className="mb-2"
                    count={g.items.length}
                    action={g.id === "run_failed" && <DismissFailedRuns items={g.items} />}
                  >
                    {g.title}
                  </SectionHeading>
                  <div className="space-y-5">
                    {g.id === FACTORY_QUESTIONS
                      ? groupFactoryQuestions(g.items).map((q) => (
                          <FactoryQuestionCard
                            key={q.key}
                            group={q}
                            focused={q.items.some((item) => item.id === focusItemId)}
                          />
                        ))
                      : g.items.map((item) => (
                          <InboxEntry
                            key={item.id}
                            item={item}
                            focused={item.id === focusItemId}
                            select={selectFor(item)}
                          />
                        ))}
                  </div>
                </section>
              ))}
            </div>
          )}

          {resolved.length > 0 && (
            <section className="mt-12">
<<<<<<< HEAD
              <SectionLabel className="mb-3">{t("inbox.recentlyResolved")}</SectionLabel>
||||||| edf40d528
              <SectionLabel className="mb-3">Recently resolved</SectionLabel>
=======
              <SectionHeading className="mb-2">Recently resolved</SectionHeading>
>>>>>>> upstream/main
              <div className="space-y-3">
                {resolved.map((item) => (
                  <InboxEntry key={item.id} item={item} focused={item.id === focusItemId} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
