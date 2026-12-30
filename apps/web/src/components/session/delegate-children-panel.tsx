import type { DelegateChild } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Bot, Coins, ExternalLink } from "lucide-react";
import { useMemo } from "react";
import { EmptyState } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { sessionStatusLabel, usd } from "@/lib/format";
import { useDelegateChildren } from "@/lib/queries";

function cost(child: DelegateChild): string | null {
  const c = child.usage?.costUsd;
  if (typeof c !== "number") return null;
  return usd(c);
}

function statusText(child: DelegateChild): string {
  return sessionStatusLabel(child.session);
}

export function DelegateChildrenPanel({ sessionId }: { sessionId: string }) {
  const { data } = useDelegateChildren(sessionId);
  const children = data ?? [];
  const groups = useMemo(() => {
    const map = new Map<string, DelegateChild[]>();
    for (const c of children) {
      const g = c.record.group;
      const list = map.get(g) ?? [];
      list.push(c);
      map.set(g, list);
    }
    return [...map.entries()];
  }, [children]);

  if (children.length === 0) return null;

  return (
    <div className="max-h-[40vh] overflow-y-auto border-t border-border bg-muted/20 px-4 py-3">
      <div className="mx-auto flex w-full max-w-(--thread-width) flex-col gap-3">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Bot className="size-3.5" />
          Delegate children
          <span className="tabular-nums">{children.length}</span>
        </div>
        {groups.map(([group, members]) => (
          <div key={group} className="flex flex-col gap-2">
            {groups.length > 1 && (
              <div className="text-2xs font-medium uppercase tracking-wide text-muted-foreground/70">
                Group {group}
              </div>
            )}
            {members.map((child) => {
              const c = cost(child);
              return (
                <div
                  key={child.session.id}
                  className="rounded-md border border-border bg-background/60 p-3 text-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <StatusDot status={child.session.status} />
                        <span className="truncate font-medium">
                          {child.session.title ?? child.session.purpose}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {statusText(child)}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {child.session.provider}
                        {child.session.model ? ` · ${child.session.model}` : ""}
                        {child.record.preset ? ` · ${child.record.preset}` : ""}
                      </div>
                      <div className="mt-1 line-clamp-2 text-xs text-foreground/80">
                        {child.record.goal}
                      </div>
                      {child.session.progress?.text &&
                        (child.session.status === "running" ||
                          child.session.status === "waiting") && (
                          <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {child.session.progress.text}
                          </div>
                        )}
                      {child.record.resultText && (
                        <div className="mt-2 rounded bg-muted/50 p-2 text-xs text-foreground/90">
                          {child.record.resultText}
                          {child.record.schemaValid === false && (
                            <span className="ml-1 text-destructive">(schema_valid: false)</span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {c && (
                        <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                          <Coins className="size-3" />
                          {c}
                        </span>
                      )}
                      <Link
                        to="/sessions/$sessionId"
                        params={{ sessionId: child.session.id }}
                        className="flex items-center gap-1 text-xs text-primary hover:underline"
                      >
                        Open <ExternalLink className="size-3" />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {children.length === 0 && <EmptyState icon={<Bot />} title="No delegate children" />}
      </div>
    </div>
  );
}
