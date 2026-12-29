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
 * Branch, ahead/behind and uncommitted count for the session's folder (its worktree, or the
 * project folder it runs in place in), with commit, push and
 * **Open PR** (asks the agent; "PR requested" until the PR is open or the turn that carried the
 * request ends without one) or the session's open PR (§9).
 */
export function GitBar({ sessionId, title }: { sessionId: string; title: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { value: message, set: setMessage, drop } = useUnsaved(`commit:${sessionId}`, "");
  const offer = usePullRequestOffer(sessionId);
  const askForPr = useAskForPullRequest(sessionId);
  const openTab = useLayoutStore((s) => s.openRightTab);
  const status = useGitStatus(sessionId);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["git-status", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["git-commits", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["diff", sessionId] });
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

  const data = status.data;
  if (!data) return null;
  const changed = data.files.length;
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
    </div>
  );
}
