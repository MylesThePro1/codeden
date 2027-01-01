import { type InboxItem, inboxAttempts } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { until } from "@/lib/format";
import { useSession } from "@/lib/queries";

/**
 * A worktree/container removal that kept failing (§9, #128): one safe action per failure
 * class, from the session's persisted cleanup state (`blocker`) -- Save & release for tracked
 * changes, Push & release for unpushed commits, Close tools & retry for an open terminal or
 * browser, Prune/Repair & retry for a missing or unverified checkout, Release anyway for
 * ignored files or a live lock -- plus Cancel to stop the automatic retries. The state
 * line reads that same persisted state, never a promise the server doesn't keep. A container
 * kept for unpushed work has no such state; its item body already says what to do.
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
  // Save & release, push & release, or close the worktree's tools: each is one safe action.
  const resolve = useMutation({
    mutationFn: (action: "save" | "push" | "close-tools") => {
      if (!item.sessionId) throw new Error("This item has no session");
      return client.workspaceAction({ sessionId: item.sessionId, action });
    },
    onError: fail,
    onSuccess: (res) => {
      if (res.ok) toast.success(res.message);
      else toast.error("Couldn't resolve it", { description: res.message });
    },
  });
  const pending = busy || removeAgain.isPending || cancel.isPending || resolve.isPending;
  const blocker = cleanup?.blocker;
  const permanent = cleanup?.permanent === true || item.permanent === true;
  // Only a permanent refusal has nothing automatic left to wait for (#637): transient
  // failures keep retrying with backoff until a long threshold, so the release is the action.
  const exhausted = !cleanup?.cancelled && permanent;
  const tries = attempts > 0 ? `${attempts} attempt${attempts === 1 ? "" : "s"} failed. ` : "";
  const state = cleanup?.cancelled
    ? "Removal cancelled — CodeDen won't retry automatically. Retry now tries again."
    : cleanup?.kept
      ? `${cleanup.kept} Save & release keeps it in a recovery point, or dismiss to keep the worktree.`
      : permanent
        ? "This won't clear by retrying. Release anyway removes the worktree as it is; the branch and its commits stay."
        : cleanup?.nextRetryAt
          ? `Retrying automatically: ${tries}Next try ${until(cleanup.nextRetryAt)}.`
          : cleanup
            ? `${tries}No automatic retry is scheduled. Release anyway removes the worktree; the branch stays.`
            : null;
  const release = () => {
    // The item body names exactly what goes: this deletes the worktree as it is.
    if (window.confirm("Release the worktree anyway? What the item lists is deleted."))
      removeAgain.mutate(true);
  };
  const releasing = (
    <Button size="sm" variant="outline" onClick={release} disabled={pending}>
      <Trash2 /> {removeAgain.isPending ? "Releasing…" : "Release anyway"}
    </Button>
  );
  const retrying = (
    <Button size="sm" onClick={() => removeAgain.mutate(false)} disabled={pending}>
      <RotateCcw /> {removeAgain.isPending ? "Removing…" : "Retry now"}
    </Button>
  );
  // One primary action per failure class; a class with no safe automatic fix falls back to
  // retry while the removal still retries, and to Release anyway once it can't.
  const primary = (() => {
    switch (blocker) {
      case "uncommitted_changes":
        // A drifted branch can't be saved without releasing: Release anyway saves it first.
        return (
          <>
            <Button size="sm" onClick={() => resolve.mutate("save")} disabled={pending}>
              <RotateCcw /> {resolve.isPending ? "Saving…" : "Save & release"}
            </Button>
            {releasing}
          </>
        );
      case "unpushed_commits":
        return (
          <Button size="sm" onClick={() => resolve.mutate("push")} disabled={pending}>
            <RotateCcw /> {resolve.isPending ? "Pushing…" : "Push & release"}
          </Button>
        );
      case "in_use":
        return (
          <Button size="sm" onClick={() => resolve.mutate("close-tools")} disabled={pending}>
            <X /> {resolve.isPending ? "Closing…" : "Close tools & retry"}
          </Button>
        );
      case "ignored_files":
        return releasing;
      case "missing":
        return (
          <Button size="sm" onClick={() => removeAgain.mutate(false)} disabled={pending}>
            <RotateCcw /> Prune & release
          </Button>
        );
      case "checkout":
        return exhausted ? releasing : retrying;
      default:
        return exhausted ? releasing : retrying;
    }
  })();
  return (
    <>
      {primary}
      {cleanup && !cleanup.cancelled && !exhausted && !cleanup.kept && (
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
