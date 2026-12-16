import { type InboxItem, inboxAttempts } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { until } from "@/lib/format";
import { useSession } from "@/lib/queries";

/**
 * A worktree/container removal that kept failing (§9, #128): Retry now archives again, which
 * removes at once (and resolves this item when it works); Cancel stops the server's bounded
 * automatic retries. The state line reads the session's persisted cleanup state — attempts,
 * next retry time, cancelled — never a promise the server doesn't keep. A container kept for
 * unpushed work has no such state; its item body already says what to do.
 */
export function CleanupFailedActions({
  item,
  busy,
  dismissButton,
}: {
  item: InboxItem;
  busy: boolean;
  dismissButton: React.ReactNode;
}) {
  const client = useClient();
  // By id: the session may be archived and out of the snapshot (§6).
  const session = useSession(item.sessionId ?? undefined) ?? null;
  const cleanup = session?.workspace?.cleanup ?? null;
  const attempts = cleanup?.attempts ?? inboxAttempts(item);
  const fail = (e: Error) => toast.error("Couldn't update the item", { description: e.message });
  // Archiving again retries the worktree removal now; the server resolves the item when it works.
  // A container kept for work it hasn't pushed (#337) can be deleted anyway from here.
  const removeAgain = useMutation({
    mutationFn: async (force: boolean) => {
      if (!item.sessionId) throw new Error("This item has no session");
      return client.archiveSession(item.sessionId, { force });
    },
    onError: fail,
    onSuccess: (res) => {
      const { status, message, unpushed } = res.worktree;
      if (status === "removed") {
        toast.success(unpushed ? "Container deleted" : "Worktree removed", {
          description: message ?? undefined,
        });
      } else if (status === "kept_changes" && unpushed) {
        toast.warning("The container was kept: it holds work that isn't pushed", {
          description: [message, "Delete anyway deletes this work for good."]
            .filter(Boolean)
            .join(". "),
          action: { label: "Delete anyway", onClick: () => removeAgain.mutate(true) },
          duration: 20_000,
        });
      } else {
        toast.error("Couldn't remove the worktree", { description: message ?? undefined });
      }
    },
  });
  const cancel = useMutation({
    mutationFn: () => {
      if (!item.sessionId) throw new Error("This item has no session");
      return client.cancelWorktreeRemoval(item.sessionId);
    },
    onError: fail,
    onSuccess: () => toast.success("Automatic removal retries cancelled"),
  });
  const pending = busy || removeAgain.isPending || cancel.isPending;
  const state = cleanup?.cancelled
    ? "Removal cancelled — CodeDen won't retry automatically."
    : cleanup?.nextRetryAt
      ? `Retrying automatically: attempt ${attempts} failed. Next try ${until(cleanup.nextRetryAt)}.`
      : cleanup
        ? `Failed after ${attempts} attempt${attempts === 1 ? "" : "s"} — automatic retries have stopped.`
        : null;
  return (
    <>
      <Button size="sm" onClick={() => removeAgain.mutate(false)} disabled={pending}>
        <RotateCcw /> {removeAgain.isPending ? "Removing…" : "Retry now"}
      </Button>
      {cleanup && !cleanup.cancelled && (
        <Button size="sm" variant="outline" onClick={() => cancel.mutate()} disabled={pending}>
          <X /> {cancel.isPending ? "Cancelling…" : "Cancel"}
        </Button>
      )}
      {dismissButton}
      {state && (
        <span className="w-full text-2xs text-muted-foreground" data-testid="cleanup-state">
          {state}
        </span>
      )}
    </>
  );
}
