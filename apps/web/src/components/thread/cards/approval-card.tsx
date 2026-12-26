import { type ApprovalDecision, type ItemOf, unseenMarked } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { Check, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import { approvalActionLabel } from "./approval-actions";
import { PlanApprovalCard } from "./plan-approval-card";

const decisionLabel: Record<ApprovalDecision, string> = {
  allow_once: "Approved once",
  allow_session: "Always allowed this session",
  deny: "Denied",
};

/** What approving the request does, in one plain line. */
const happens: Record<ItemOf<"approval_request">["action"], string> = {
  command: "The command runs with your permissions.",
  file_change: "The files it names are created or changed.",
  outside_worktree: "It reads or changes something outside your worktree.",
  network: "It contacts the address and may download or send data.",
  git_destructive: "Git history or refs change (a force push, a branch delete).",
  secrets: "A credentials file is read and its contents reach the agent.",
  tool: "The tool runs with the arguments shown.",
  plan: "The agent stops planning and starts implementing.",
  other: "The action shown runs.",
};

/** Whether the request can be taken back, in one plain line. */
const undo: Record<ItemOf<"approval_request">["action"], string> = {
  command: "Not always: whatever it deletes or overwrites is gone.",
  file_change:
    "Usually: edits in a git worktree can be reverted; files outside one may not be tracked.",
  outside_worktree: "Not always: changes outside the worktree aren't tracked by git.",
  network: "Not always: a download can be deleted, but what was sent can't be recalled.",
  git_destructive: "Not always: a force push or branch delete can drop commits.",
  secrets: "No: a secret that was read can't be unread. Rotate it if it leaked.",
  tool: "Not always: it depends on what the tool does.",
  plan: "Yes: you can keep planning instead, with a note.",
  other: "Not always.",
};

/**
 * An approval the agent is waiting on (§11.2), answerable inline. Plan approvals (plan mode)
 * get their own card; `plan` is the plan they approve, for views without the plan card.
 */
export function ApprovalCard({
  item,
  sessionId,
  compact = false,
  plan,
}: {
  item: ItemOf<"approval_request">;
  sessionId: string;
  compact?: boolean;
  plan?: string;
}) {
  if (item.action === "plan") {
    return <PlanApprovalCard item={item} sessionId={sessionId} compact={compact} plan={plan} />;
  }
  return <ActionApprovalCard item={item} sessionId={sessionId} />;
}

function ActionApprovalCard({
  item,
  sessionId,
}: {
  item: ItemOf<"approval_request">;
  sessionId: string;
}) {
  const client = useClient();
  const pending = item.status === "in_progress";
  const decide = useMutation({
    mutationFn: (decision: ApprovalDecision) =>
      client.respond(sessionId, item.requestId, { kind: "approval", decision }),
    onError: (e) => toast.error("Couldn't send the decision", { description: e.message }),
  });

  if (!pending) {
    const auto = item.autoApproved;
    const denied = item.decision === "deny" || item.status === "declined";
    const Icon = denied || auto ? ShieldX : ShieldCheck;
    return (
      <div
        className={cn(
          "flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px]",
          auto
            ? "border-status-failed/40 bg-status-failed/[0.05] text-status-failed"
            : "border-border bg-card/50 text-muted-foreground",
        )}
        data-audit={auto ? "auto-approved" : undefined}
      >
        <Icon
          className={cn(
            "size-4 shrink-0",
            denied || auto ? "text-status-failed" : "text-status-done",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.title}</span>
          {auto && <span className="block truncate text-2xs opacity-80">{auto.reason}</span>}
        </span>
        <span className="ml-auto shrink-0 text-2xs">
          {auto
            ? `Auto-approved · ${auto.level === "unrestricted" ? "Unrestricted" : auto.level}`
            : item.decision
              ? decisionLabel[item.decision]
              : "Cancelled"}
          {!auto && item.decidedBy && item.decidedBy !== "user" ? ` by ${item.decidedBy}` : ""}
        </span>
      </div>
    );
  }

  const busy = decide.isPending || decide.isSuccess;
  const args = toolArguments(item);
  return (
    <div className="overflow-hidden rounded-2xl border border-status-waiting/35 bg-card bg-linear-to-br from-status-waiting/[0.07] to-transparent shadow-sm animate-rise">
      <div className="flex items-center flex-wrap gap-2 px-4 pt-4 sm:px-5">
        <ShieldAlert className="size-4 text-status-waiting" />
        <span className="text-xs font-semibold text-status-waiting">Approval needed</span>
        <span className="ml-auto rounded-full border border-status-waiting/25 px-2 py-px text-3xs text-status-waiting/90">
          {approvalActionLabel[item.action]}
        </span>
      </div>
      <div className="space-y-3 p-4 pt-2 wrap-anywhere sm:px-5 sm:pb-5">
        <p className="text-base font-semibold tracking-tight">{unseenMarked(item.title)}</p>
        <dl className="space-y-1.5 rounded-lg border border-border/70 bg-surface/50 px-3 py-2 text-[12px] leading-relaxed">
          <div>
            <dt className="inline font-medium text-foreground/80">What happens: </dt>
            <dd className="inline text-muted-foreground">{happens[item.action]}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-foreground/80">What could go wrong: </dt>
            <dd className="inline text-muted-foreground">
              {item.reason ? unseenMarked(item.reason) : "It depends on what the action does."}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-foreground/80">Can it be undone: </dt>
            <dd className="inline text-muted-foreground">{undo[item.action]}</dd>
          </div>
        </dl>
        {item.command && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border bg-surface px-3 py-2 font-mono text-[12px] text-foreground/90 scroll-thin">
            <span className="text-muted-foreground select-none">$ </span>
            {unseenMarked(item.command)}
          </pre>
        )}
        {item.paths && item.paths.length > 0 && (
          <div className="font-mono text-2xs text-muted-foreground">
            {unseenMarked(item.paths.join(" · "))}
          </div>
        )}
        {item.url && (
          // Only web links reach a card (the contract checks); the user opens it themselves.
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block font-mono text-[12px] link"
          >
            {unseenMarked(item.url)}
          </a>
        )}
        {args && (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border bg-surface px-3 py-2 font-mono text-[12px] text-foreground/90 scroll-thin">
            {unseenMarked(args)}
          </pre>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {item.options.includes("allow_once") && (
            <Button size="default" disabled={busy} onClick={() => decide.mutate("allow_once")}>
              <Check /> Approve once
            </Button>
          )}
          {item.options.includes("deny") && (
            <Button
              size="default"
              variant="outline"
              disabled={busy}
              className="hover:text-status-failed"
              onClick={() => decide.mutate("deny")}
            >
              Deny
            </Button>
          )}
          {item.options.includes("allow_session") && (
            <Button
              size="default"
              variant="ghost"
              disabled={busy}
              onClick={() => decide.mutate("allow_session")}
            >
              Always allow this session
            </Button>
          )}
          {item.cwd && (
            <span className="ml-auto min-w-0 font-mono text-3xs text-muted-foreground">
              {unseenMarked(item.cwd)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Everything the tool would be given, whatever the approval is about: the permissions it asks for
 * or what it would write are only here. Not when that is just the command, which is shown above.
 */
function toolArguments(item: ItemOf<"approval_request">): string | undefined {
  const { toolInput: input, command } = item;
  if (input === undefined || input === null) return undefined;
  if (typeof input === "object" && !Array.isArray(input)) {
    const fields = Object.entries(input);
    if (fields.every(([key, value]) => key === "command" && value === command)) return undefined;
  }
  return JSON.stringify(input, null, 2);
}
