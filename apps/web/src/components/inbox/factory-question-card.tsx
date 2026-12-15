import type { InboxItem } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, CircleDot, HelpCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ProjectTile } from "@/components/shell/sidebar/project-group";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { ago } from "@/lib/format";
import type { FactoryQuestion } from "@/lib/inbox";
import { useProject } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useBulkDismiss } from "./bulk-dismiss";
import { FOCUSED_ENTRY, inboxEntryId } from "./inbox-entry";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One repeat's project, session and age. */
function Repeat({ item }: { item: InboxItem }) {
  const project = useProject(item.projectId);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {project && <ProjectTile project={project} />}
      <span className="truncate">{project?.name ?? "Global"}</span>
      {item.sessionId && (
        <Link
          to="/sessions/$sessionId"
          params={{ sessionId: item.sessionId }}
          className="shrink-0 hover:text-foreground"
        >
          Session
        </Link>
      )}
      {item.issue && (
        <span className="flex shrink-0 items-center gap-0.5">
          <CircleDot className="size-3 text-status-done" />#{item.issue.number}
        </span>
      )}
      <span className="shrink-0 opacity-70">{ago(item.createdAt)}</span>
    </span>
  );
}

/**
 * One factory question (§11.1), every open repeat of it from every project merged: the
 * one-sentence question, the recommendation, up to three answer buttons and a free-text reply.
 * An answer goes to every repeat's own session in one request. The repeats that need nothing
 * are collapsed under "Already decided, nothing needed", cleared together.
 */
export function FactoryQuestionCard({
  group,
  focused = false,
}: {
  group: FactoryQuestion;
  focused?: boolean;
}) {
  const client = useClient();
  const [reply, setReply] = useState("");
  const [decidedOpen, setDecidedOpen] = useState(false);
  const clear = useBulkDismiss((n) => count(n, "decision note"));
  const answer = useMutation({
    mutationFn: (text: string) =>
      client.answerInbox(group.items.map((item) => ({ id: item.id, answer: text }))),
    onSuccess: (res) => {
      const failed = res.results.filter((r) => !r.ok);
      const ok = res.results.length - failed.length;
      if (failed.length === 0) {
        toast.success(`Answered ${count(ok, "question")}`);
        return;
      }
      toast.warning(`Answered ${ok} of ${count(res.results.length, "question")}`, {
        description: failed
          .map((r) => r.error)
          .filter((e, i, all) => e && all.indexOf(e) === i)
          .join("; "),
      });
    },
    onError: (e: Error) => toast.error("Couldn't answer", { description: e.message }),
  });
  const lead = group.waiting[0] ?? group.items[0];
  if (!lead) return null;
  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || answer.isPending) return;
    answer.mutate(trimmed, { onSuccess: () => setReply("") });
  };

  return (
    <article
      id={inboxEntryId(lead.id)}
      className={cn("animate-rise", focused && FOCUSED_ENTRY)}
      data-kind="factory_question"
      data-testid="factory-question"
    >
      {/* A repeat other than the lead is still findable when a toast opens it. */}
      {group.items
        .filter((item) => item.id !== lead.id)
        .map((item) => (
          <span key={item.id} id={inboxEntryId(item.id)} />
        ))}
      <div className="rounded-xl border border-border bg-card">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-2xs text-muted-foreground">
          <HelpCircle className="size-3.5 text-primary" />
          <span className="font-semibold tracking-wider uppercase">Factory question</span>
          {group.items.length > 1 && (
            <span className="rounded-full bg-muted px-2 py-px" data-testid="repeat-count">
              {group.items.length} repeats
            </span>
          )}
          {group.waiting.length === 0 && (
            <span className="ml-auto text-status-done">Already decided</span>
          )}
        </div>
        <div className="space-y-3 px-4 py-3">
          <h3 className="text-[14px] font-medium" data-testid="question">
            {group.question}
          </h3>
          {group.waiting.length > 0 && (
            <>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                <span className="font-medium text-foreground">Recommended:</span>{" "}
                {group.recommendation}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {group.options.map((option) => (
                  <Button
                    key={option}
                    size="sm"
                    variant="outline"
                    disabled={answer.isPending}
                    onClick={() => send(option)}
                  >
                    {option}
                  </Button>
                ))}
                <form
                  className="flex min-w-0 flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    send(reply);
                  }}
                >
                  <Input
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder="Or answer in your own words…"
                    aria-label="Answer in your own words"
                    className="h-8 min-w-0 text-[13px]"
                  />
                  <Button size="sm" type="submit" disabled={answer.isPending || !reply.trim()}>
                    {answer.isPending ? "Sending…" : "Answer"}
                  </Button>
                </form>
              </div>
            </>
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-muted-foreground">
            {group.waiting.map((item) => (
              <Repeat key={item.id} item={item} />
            ))}
          </div>
          {group.decided.length > 0 && (
            <div className="rounded-lg border border-border bg-surface/60">
              <div className="flex items-center gap-1 px-2 py-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground"
                  aria-expanded={decidedOpen}
                  onClick={() => setDecidedOpen((open) => !open)}
                >
                  {decidedOpen ? <ChevronDown /> : <ChevronRight />}
                  Already decided, nothing needed · {group.decided.length}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto text-muted-foreground"
                  disabled={clear.isPending}
                  onClick={() => clear.mutate(group.decided)}
                >
                  Clear all
                </Button>
              </div>
              {decidedOpen && (
                <ul className="space-y-2 border-t border-border px-3 py-2">
                  {group.decided.map((item) => (
                    <li key={item.id} className="space-y-1 text-[13px]">
                      <Repeat item={item} />
                      <p className="text-muted-foreground">
                        {item.decision?.recommendation ?? item.body}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
