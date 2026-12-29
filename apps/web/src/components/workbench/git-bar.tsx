import type { GitStashRequest } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, GitBranch, GitCommitHorizontal, GitPullRequest, History } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { isNotGitRepo } from "@/lib/session-workspace";
import { useLayoutStore } from "@/stores/layout";
import { useUnsaved } from "@/stores/unsaved";
import { useAskForPullRequest, usePullRequestOffer } from "./open-pr";
import { PrRequestedButton, PushToastPrAction } from "./open-pr-controls";

/**
 * The session folder's git status, polled. Fails with `not_a_repo` (`isNotGitRepo`) when the
 * session runs in place in a folder that isn't a git repository; polling stops then, and the
 * next mount (opening the tab again) asks again.
 */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Date.now() - then;
  const sec = Math.round(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function useGitStatus(sessionId: string) {
  const client = useClient();
  return useQuery({
    queryKey: ["git-status", sessionId],
    queryFn: () => client.gitStatus(sessionId),
    retry: false,
    refetchInterval: (query) => (isNotGitRepo(query.state.error) ? false : 15_000),
  });
}

/**
 * The session's stashes. Refetched after every stash write and on mount.
 */
export function useGitStashes(sessionId: string) {
  const client = useClient();
  return useQuery({
    queryKey: ["git-stashes", sessionId],
    queryFn: () => client.gitStashes(sessionId),
    retry: false,
  });
}

function relativeTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const diff = Date.now() - at;
  if (diff < 60_000) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * Branch, ahead/behind and uncommitted count for the session's folder (its worktree, or the
 * project folder it runs in place in), with commit, push, stash and
 * **Open PR** (asks the agent; "PR requested" until the PR is open or the turn that carried the
 * request ends without one) or the session's open PR (§9).
 */
export function GitBar({ sessionId, title }: { sessionId: string; title: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [stashListOpen, setStashListOpen] = useState(false);
  const [stashChangesOpen, setStashChangesOpen] = useState(false);
  const { value: message, set: setMessage, drop } = useUnsaved(`commit:${sessionId}`, "");
  const {
    value: stashMessage,
    set: setStashMessage,
    drop: dropStashMessage,
  } = useUnsaved(`stash:${sessionId}`, "");
  const offer = usePullRequestOffer(sessionId);
  const askForPr = useAskForPullRequest(sessionId);
  const openTab = useLayoutStore((s) => s.openRightTab);
  const status = useGitStatus(sessionId);
  const stashes = useGitStashes(sessionId);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["git-status", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["git-commits", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["diff", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["files", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["git-stashes", sessionId] });
  };
  const [commitsOpen, setCommitsOpen] = useState(false);
  const commits = useQuery({
    queryKey: ["git-commits", sessionId],
    queryFn: () => client.gitCommits(sessionId),
    enabled: commitsOpen,
    retry: false,
  });
  const commit = useMutation({
    mutationFn: () => client.gitCommit(sessionId, { message: message.trim() }),
    onSuccess: (r) => {
      setOpen(false);
      drop();
      toast.success(r.commit ? `Committed ${r.commit.slice(0, 7)}` : "Nothing to commit");
      refresh();
    },
    onError: (e) => toast.error("Commit failed", { description: e.message }),
  });
  const push = useMutation({
    mutationFn: () => client.gitPush(sessionId, {}),
    onSuccess: (r) => {
      toast.success(`Pushed ${r.branch} to ${r.remote}`, {
        action: <PushToastPrAction sessionId={sessionId} />,
      });
      refresh();
    },
    onError: (e) => toast.error("Push failed", { description: e.message }),
  });
  const stash = useMutation({
    mutationFn: (req: GitStashRequest) => client.gitStash(sessionId, req),
    onSuccess: (r) => {
      if (r.nothingToStash) toast.info("Nothing to stash");
      else toast.success("Stash updated");
      refresh();
    },
    onError: (e) => toast.error("Stash failed", { description: e.message }),
  });

  const data = status.data;
  if (!data) return null;
  const changed = data.files.length;
  const stashEntries = stashes.data?.stashes ?? [];
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-3 text-2xs whitespace-nowrap text-muted-foreground scroll-thin pointer-coarse:h-auto pointer-coarse:min-h-10">
      <GitBranch className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate font-mono" title={data.branch ?? undefined}>
        {data.branch ?? "detached"}
      </span>
      {(data.ahead > 0 || data.behind > 0) && (
        <span className="shrink-0 tabular-nums">
          ↑{data.ahead} ↓{data.behind}
        </span>
      )}
      <span className="shrink-0">{changed === 0 ? "clean" : `${changed} uncommitted`}</span>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Popover open={commitsOpen} onOpenChange={setCommitsOpen}>
          <PopoverTrigger asChild>
            <Button size="xs" variant="ghost">
              <History /> Commits
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80 p-0" align="end">
            <div className="max-h-80 overflow-y-auto p-2">
              {isNotGitRepo(status.error) || isNotGitRepo(commits.error) ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">Not a git repository.</p>
              ) : commits.isLoading ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">Loading commits…</p>
              ) : commits.isError ? (
                <p className="px-2 py-3 text-xs text-destructive">
                  {commits.error?.message ?? "Failed to load commits"}
                </p>
              ) : (commits.data?.commits.length ?? 0) === 0 ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">No commits yet.</p>
              ) : (
                <ul className="space-y-1">
                  {commits.data?.commits.map((c) => (
                    <li key={c.sha} className="flex items-start gap-2 rounded px-2 py-1.5 text-xs">
                      <span className="shrink-0 font-mono text-muted-foreground">
                        {c.sha.slice(0, 7)}
                      </span>
                      <span className="min-w-0 flex-1 truncate" title={c.subject}>
                        {c.subject}
                      </span>
                      <span className="shrink-0 text-muted-foreground">{relativeTime(c.date)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </PopoverContent>
        </Popover>
        <Button
          size="xs"
          variant="ghost"
          disabled={changed === 0}
          onClick={() => {
            setMessage((m) => m || title);
            setOpen(true);
          }}
        >
          <GitCommitHorizontal /> Commit
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={push.isPending || !data.branch}
          onClick={() => push.mutate()}
        >
          <ArrowUp /> {push.isPending ? "Pushing…" : "Push"}
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setStashListOpen(true)}>
          Stash
        </Button>
        {changed > 0 && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setStashMessage((m) => m || title);
              setStashChangesOpen(true);
            }}
          >
            Stash changes
          </Button>
        )}
        {offer.pr ? (
          <Button
            size="xs"
            variant="ghost"
            title={offer.pr.title ?? `Pull request #${offer.pr.number}`}
            onClick={() => openTab("github")}
          >
            <GitPullRequest /> PR #{offer.pr.number}
          </Button>
        ) : offer.requested ? (
          <PrRequestedButton requested={offer.requested} size="xs" variant="ghost" />
        ) : (
          offer.canAsk && (
            <Button
              size="xs"
              variant="ghost"
              title="Ask the agent to open a pull request for this work"
              onClick={askForPr}
            >
              <GitPullRequest /> Open PR
            </Button>
          )
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Commit changes</DialogTitle>
            <DialogDescription>
              Stages all {changed} changed file{changed === 1 ? "" : "s"} in the session's folder.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="min-h-24 font-mono text-[13px]"
            aria-label="Commit message"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!message.trim() || commit.isPending} onClick={() => commit.mutate()}>
              {commit.isPending ? "Committing…" : "Commit"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={stashChangesOpen} onOpenChange={setStashChangesOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Stash changes</DialogTitle>
            <DialogDescription>
              Stashes the {changed} uncommitted file{changed === 1 ? "" : "s"} in the session's
              folder.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={stashMessage}
            onChange={(e) => setStashMessage(e.target.value)}
            className="min-h-24 font-mono text-[13px]"
            aria-label="Stash message"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setStashChangesOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={stash.isPending}
              onClick={() => {
                stash.mutate({ action: "push", message: stashMessage.trim() || undefined });
                setStashChangesOpen(false);
                dropStashMessage();
              }}
            >
              {stash.isPending ? "Stashing…" : "Stash"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={stashListOpen} onOpenChange={setStashListOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Stashes</DialogTitle>
            <DialogDescription>The session's stashes.</DialogDescription>
          </DialogHeader>
          {stashEntries.length === 0 ? (
            <p className="text-sm text-muted-foreground">No stashes yet.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {stashEntries.map((entry) => (
                <li
                  key={entry.index}
                  className="flex items-center gap-2 rounded-md border border-border px-2 py-1"
                >
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[13px]"
                    title={entry.message}
                  >
                    {entry.message}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {entry.sha.slice(0, 7)}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {relativeTime(entry.createdAt)}
                  </span>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={stash.isPending}
                      onClick={() => stash.mutate({ action: "apply", index: entry.index })}
                    >
                      Apply
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={stash.isPending}
                      onClick={() => stash.mutate({ action: "pop", index: entry.index })}
                    >
                      Pop
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={stash.isPending}
                      onClick={() => {
                        if (window.confirm(`Drop the stash at index ${entry.index}?`)) {
                          stash.mutate({ action: "drop", index: entry.index });
                        }
                      }}
                    >
                      Drop
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
