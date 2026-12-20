import { type InboxItem, inboxAttempts } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { until } from "@/lib/format";
import { useSession } from "@/lib/queries";

/**
 * A worktree/container removal that kept failing (§9, #128): Retry now archives again, which
 * removes at once (and resolves this item when it works); Cancel stops the server's bounded
 * automatic retries. A permanent refusal (unpushed commits, undeclared ignored files) also
 * offers Release anyway, which archives with force. The state line reads the session's
 * persisted cleanup state — attempts, next retry time, cancelled, permanent — never a promise
 * the server doesn't keep. A container kept for unpushed work has no such state; its item body
 * already says what to do.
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
  const permanent = cleanup?.permanent === true || item.permanent === true;
  // Nothing automatic is left to wait for: the only useful action is a release.
  const exhausted =
    !cleanup?.cancelled && (permanent || (!!cleanup && !cleanup.nextRetryAt && attempts >= 3));
  const state = cleanup?.cancelled
    ? "Removal cancelled — CodeDen won't retry automatically. Retry now tries again."
    : permanent
      ? "This won't clear by retrying. Release anyway removes the worktree as it is; the branch and its commits stay."
      : cleanup?.nextRetryAt
        ? `Retrying automatically: attempt ${attempts} failed. Next try ${until(cleanup.nextRetryAt)}.`
        : cleanup
          ? `Failed after ${attempts} attempt${attempts === 1 ? "" : "s"} — automatic retries have stopped. Release anyway removes the worktree; the branch stays.`
          : null;
  const release = () => {
    // The item body names exactly what goes: this deletes the worktree as it is.
    if (window.confirm("Release the worktree anyway? What the item lists is deleted."))
      removeAgain.mutate(true);
  };
  return (
    <>
      {exhausted ? (
        <Button size="sm" variant="outline" onClick={release} disabled={pending}>
          <Trash2 /> {removeAgain.isPending ? "Releasing…" : "Release anyway"}
        </Button>
      ) : (
        <Button size="sm" onClick={() => removeAgain.mutate(false)} disabled={pending}>
          <RotateCcw /> {removeAgain.isPending ? "Removing…" : "Retry now"}
        </Button>
      )}
      {cleanup && !cleanup.cancelled && !exhausted && (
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
