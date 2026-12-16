import type { RewindScope, Session } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Rewind } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { useSession } from "@/lib/queries";
import { useRewindSession } from "@/lib/session-actions";
import type { TimelineRow } from "@/lib/transcript/timeline";
import { cn } from "@/lib/utils";

type TurnEnd = Extract<TimelineRow, { type: "turn-end" }>;

const listNames = (paths: string[]) =>
  paths.slice(0, 12).join(", ") + (paths.length > 12 ? ` and ${paths.length - 12} more` : "");

/**
 * Whether a finished turn of the session's own thread can be rewound to (in place, §9): the
 * dialog's options say what each scope needs (a checkpoint, a provider that can rewind a
 * conversation), disabled with the reason.
 */
export const rewindableTurn = (session: Session, row: TurnEnd) =>
  row.turn.threadId === session.rootThreadId && row.turn.status !== "running";

const SCOPES: { scope: RewindScope; label: string; detail: string }[] = [
  {
    scope: "code",
    label: "Code only",
    detail: "Restore the files to how they were after this turn. Every message stays.",
  },
  {
    scope: "conversation",
    label: "Conversation only",
    detail:
      "Continue from the end of this turn. The files keep what later turns made; later turns stay in this transcript.",
  },
  {
    scope: "both",
    label: "Code and conversation",
    detail: "Both restored and rewound. Later turns stay in this transcript and the log.",
  },
];

/**
 * "Rewind…" on a finished turn's footer: this session, in place, continues from the end of
 * that turn — the code, the conversation, or both — instead of forking a new session.
 */
export function RewindButton({ sessionId, row }: { sessionId: string; row: TurnEnd }) {
  const session = useSession(sessionId);
  const [open, setOpen] = useState(false);
  if (!session || !rewindableTurn(session, row)) return null;
  return (
    <>
      <button
        type="button"
        title="Rewind this session to after this turn, in place"
        onClick={() => setOpen(true)}
        className="flex shrink-0 items-center gap-1 bg-background pl-2 whitespace-nowrap text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 touch:static touch:pl-0 touch:opacity-100 aria-disabled:cursor-not-allowed aria-disabled:hover:text-muted-foreground"
      >
        <Rewind className="size-3" /> Rewind…
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && (
          <RewindForm session={session} turnId={row.turn.id} onDone={() => setOpen(false)} />
        )}
      </Dialog>
    </>
  );
}

function RewindForm({
  session,
  turnId,
  onDone,
}: {
  session: Session;
  turnId: string;
  onDone: () => void;
}) {
  const rewind = useRewindSession(session);
  const client = useClient();
  // What the code side would lose, listed before confirming: later turns' files (put back
  // or deleted) and any uncovered hand edits a code rewind would refuse on.
  const preview = useQuery({
    queryKey: ["rewind-preview", session.id, turnId],
    queryFn: () => client.rewindPreview(session.id, turnId),
  });
  const losses = preview.data?.losses ?? [];
  const dirty = preview.data?.dirty ?? [];
  const codeProblem = preview.isError
    ? preview.error instanceof Error
      ? preview.error.message
      : "Couldn't check what a code rewind would lose."
    : preview.data && preview.data.checkpointIndex === null
      ? "No checkpoint snapshot of the code at the end of this turn, so the code options are unavailable."
      : dirty.length > 0
        ? `Changes no checkpoint covers (${listNames(dirty)}): finish or discard them first — a code rewind would lose them.`
        : null;
  const blocked = (scope: RewindScope) =>
    rewind.blockedFor(scope) ?? (scope === "conversation" ? null : codeProblem);
  const [scope, setScope] = useState<RewindScope>(() =>
    blocked("both") === null ? "both" : blocked("code") === null ? "code" : "conversation",
  );
  const [focus, setFocus] = useState("");
  const trimmed = focus.trim();
  const compact = rewind.provider?.capabilities.compact === true;
  const focusSupported = rewind.provider?.capabilities.compactFocus === true;
  const focusProblem = trimmed
    ? !compact
      ? `${rewind.provider?.displayName ?? "This provider"} can't compact a conversation, so a guided summary can't run.`
      : null
    : null;
  const problem = blocked(scope) ?? focusProblem;
  const submit = async () => {
    if (problem || rewind.pending) return;
    try {
      await rewind.rewindAsync({
        turnId,
        scope,
        ...(trimmed ? { summarizeFocus: trimmed } : {}),
      });
      onDone();
    } catch {
      // The mutation's toast already says why; the dialog stays for another try.
    }
  };

  return (
    <DialogContent className="sm:max-w-lg" data-testid="rewind-dialog">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Rewind className="size-4 text-muted-foreground" /> Rewind this session
        </DialogTitle>
        <DialogDescription>
          This session continues from the end of that turn, in place. The turns after it stay in
          this transcript and the event log; they just stop being where the agent resumes from.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          {SCOPES.map(({ scope: value, label, detail }) => {
            const reason = blocked(value);
            const selected = scope === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                disabled={reason !== null}
                onClick={() => setScope(value)}
                className={cn(
                  "w-full rounded-lg border border-border px-3 py-2 text-left",
                  selected && "border-foreground/40 bg-muted/50",
                  reason !== null && "cursor-not-allowed opacity-50",
                )}
              >
                <span className="block text-sm font-medium">{label}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
                {reason && <span className="mt-1 block text-xs text-status-waiting">{reason}</span>}
              </button>
            );
          })}
        </div>
        {scope !== "conversation" && (preview.isPending || losses.length > 0) && (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground" role="status">
            {preview.isPending && <p>Checking what a code rewind would lose…</p>}
            {losses.filter((l) => l.change === "restore").map((l) => l.path).length > 0 && (
              <p>
                Put back to how they were after this turn:{" "}
                {listNames(losses.filter((l) => l.change === "restore").map((l) => l.path))}
              </p>
            )}
            {losses.filter((l) => l.change === "delete").length > 0 && (
              <p>
                Deleted (created after this turn):{" "}
                {listNames(losses.filter((l) => l.change === "delete").map((l) => l.path))}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="rewind-focus">
            Summarize, keeping… <span className="font-normal text-muted-foreground">Optional</span>
          </Label>
          <Textarea
            id="rewind-focus"
            value={focus}
            maxLength={2_000}
            rows={2}
            placeholder="The auth discussion"
            disabled={rewind.pending}
            onChange={(e) => setFocus(e.target.value)}
          />
          {trimmed && compact && !focusSupported && (
            <p className="text-xs text-muted-foreground" role="status">
              {rewind.provider?.displayName ?? "This provider"} can't focus a compaction, so the
              whole conversation will be summarized instead.
            </p>
          )}
          {focusProblem && (
            <p className="text-xs text-status-waiting" role="status">
              {focusProblem}
            </p>
          )}
        </div>
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button onClick={() => void submit()} disabled={problem !== null || rewind.pending}>
          {rewind.pending && <Loader2 className="animate-spin" aria-hidden />}
          Rewind
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
