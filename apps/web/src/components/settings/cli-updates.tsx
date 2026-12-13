import type { CliUpdate, CliUpdateStatus } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Copy, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ProviderMark } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { copyWithFeedback } from "@/lib/copy";
import { setupKey } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SettingsSection } from "./settings-ui";

function ToolRow({ tool, busy, review }: { tool: CliUpdate; busy: boolean; review: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <ProviderMark provider={tool.id} className="size-5 shrink-0" />
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium">{tool.label}</div>
          <div className="flex flex-wrap items-center gap-x-1.5 break-all font-mono text-2xs text-muted-foreground">
            <span title={tool.executablePath}>{tool.current}</span>
            {tool.updateAvailable && (
              <>
                <ArrowRight className="size-3" aria-label="update available" />
                <span className="text-foreground">{tool.latest}</span>
              </>
            )}
          </div>
        </div>
      </div>
      {tool.command ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={review}
          aria-label={`${tool.updateAvailable ? "Update" : "Check and update"} ${tool.label}`}
        >
          {tool.updateAvailable ? "Update" : "Check and update"}
        </Button>
      ) : tool.latest && !tool.updateAvailable ? (
        <span className="flex items-center gap-1 text-2xs text-muted-foreground">
          <Check className="size-3.5 text-status-done" /> Up to date
        </span>
      ) : null}
      {tool.error && (
        <div className="basis-full pl-8 text-2xs text-status-waiting">
          {tool.error}
          {tool.updateAvailable && <div className="break-all font-mono">{tool.executablePath}</div>}
        </div>
      )}
    </div>
  );
}

/** The preview is inert. Only the confirmed tool and version preconditions go to the server. */
export function CliUpdates() {
  const { query, queryKey, enabled, count } = useCliUpdates();
  const client = useClient();
  const cache = useQueryClient();
  const [selected, select] = useState<CliUpdate | null>(null);
  const publish = async (status: CliUpdateStatus) => {
    await cache.cancelQueries({ queryKey });
    cache.setQueryData(queryKey, status);
    void cache.invalidateQueries({ queryKey: setupKey });
  };
  const check = useMutation({
    mutationFn: () => client.getCliUpdates(true),
    onSuccess: publish,
  });
  const install = useMutation({
    mutationFn: ({ id, current, latest, executablePath }: CliUpdate) =>
      client.installCliUpdate({ id, current, latest, executablePath }),
    onSuccess: async (status, tool) => {
      await publish(status);
      select(null);
      const version = status.tools.find((t) => t.id === tool.id)?.current;
      toast.success(
        version === tool.current
          ? `${tool.label} checked · still on ${version}`
          : `${tool.label} updated to ${version}`,
      );
    },
    onError: () => {
      void cache.invalidateQueries({ queryKey: setupKey });
      void cache.invalidateQueries({ queryKey });
    },
  });
  const checking = query.isFetching || check.isPending;
  const busy = checking || install.isPending;
  const status = query.data;
  const checked = status?.checkedAt && new Date(status.checkedAt);
  return (
    <SettingsSection
      title="CLI updates"
      description="New models may require a newer CLI. Each update needs your approval."
      hint="CodeDen checks npm for releases every six hours while open. Tools with their own update channels may offer different versions. Turn checks off in General → Updates."
    >
      {!enabled ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          CLI checks are off. Enable updates in General or check your server configuration.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="text-xs text-muted-foreground" role="status">
              {checking ? (
                "Checking versions…"
              ) : query.isError || check.isError ? (
                <span className="text-status-waiting">Couldn't check versions. Try again.</span>
              ) : !status?.tools.length ? (
                "No supported CLIs detected."
              ) : (
                <>
                  {count > 0 && (
                    <span className="font-medium text-foreground">
                      {count} update{count === 1 ? "" : "s"} available ·{" "}
                    </span>
                  )}
                  {checked
                    ? "Checked " +
                      checked.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
                    : "Local installation"}
                </>
              )}
            </div>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => check.mutate()}>
              <RefreshCw className={cn(checking && "animate-spin")} /> Check now
            </Button>
          </div>
          {status?.tools.map((tool) => (
            <ToolRow
              key={tool.id}
              tool={tool}
              busy={busy}
              review={() => {
                install.reset();
                select(tool);
              }}
            />
          ))}
        </>
      )}
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !install.isPending) select(null);
        }}
      >
        {selected && (
          <DialogContent className="sm:max-w-md" showCloseButton={!install.isPending}>
            <DialogHeader>
              <DialogTitle>
                {selected.latest ? "Update" : "Check and update"} {selected.label}?
              </DialogTitle>
              <DialogDescription>
                {selected.latest
                  ? `Installed ${selected.current} · Available ${selected.latest}. `
                  : `Installed ${selected.current}. The tool checks and installs its own updates. `}
                This changes the CLI for other apps that use it. Finish active sessions first.
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0 space-y-2 text-xs">
              <p className="break-all text-muted-foreground">{selected.executablePath}</p>
              <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
                <code className="min-w-0 flex-1 break-all">{selected.command}</code>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Copy command"
                  onClick={() => void copyWithFeedback(selected.command ?? "", "Command copied")}
                >
                  <Copy />
                </Button>
              </div>
              {install.error && (
                <p role="alert" className="text-status-failed">
                  {install.error.message}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={install.isPending} onClick={() => select(null)}>
                Cancel
              </Button>
              <Button disabled={busy || !enabled} onClick={() => install.mutate(selected)}>
                {install.isPending ? (
                  <>
                    <Loader2 className="animate-spin" /> Updating…
                  </>
                ) : (
                  "Update now"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </SettingsSection>
  );
}
