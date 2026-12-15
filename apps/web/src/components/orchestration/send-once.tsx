import type {
  SendOnceBatch,
  SendOncePart,
  SendOncePartStatus,
  SendOncePreview,
  SendOncePreviewPart,
  SendOnceResultItem,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Clock,
  Loader2,
  Plus,
  Split,
  TriangleAlert,
  X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { ageShort } from "@/lib/format";
import { useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";

const UNASSIGNED = "none";
const newPartId = () => `sop_${crypto.randomUUID()}`;

const statusText: Record<SendOncePartStatus, string> = {
  pending: "Not sent",
  unassigned: "Unassigned",
  conflict: "Conflict",
  skipped: "Skipped",
  created: "Created",
  queued: "Queued",
  starting: "Starting",
  running: "Working",
  waiting: "Needs you",
  idle: "Done",
  interrupted: "Interrupted",
  completed: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

/** Icon and tone of a part's status, so the whole batch reads at a glance. */
function StatusMark({ status, done }: { status: SendOncePartStatus; done: boolean }) {
  const Icon = done
    ? status === "failed" || status === "conflict"
      ? CircleAlert
      : CircleCheck
    : status === "waiting"
      ? TriangleAlert
      : status === "running" || status === "starting"
        ? Loader2
        : Clock;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs",
        status === "failed" || status === "conflict"
          ? "text-destructive"
          : status === "waiting"
            ? "text-status-waiting"
            : done
              ? "text-status-idle"
              : "text-muted-foreground",
      )}
    >
      <Icon className={cn("size-3.5", !done && Icon === Loader2 && "animate-spin")} />
      {statusText[status]}
    </span>
  );
}

function PartRow({ item }: { item: SendOnceResultItem }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-card/50 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium">
            {item.projectName ?? "No project"}
          </span>
          <StatusMark status={item.status} done={item.done} />
        </div>
        <div className="truncate text-xs text-muted-foreground">{item.title ?? item.text}</div>
        {item.error && <div className="truncate text-xs text-destructive">{item.error}</div>}
      </div>
      {item.link && (
        <a
          href={item.link}
          className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
        >
          Open session
        </a>
      )}
    </div>
  );
}

/** One sent batch with its parts; also used by project groups' cross-project changes (#34). */
export function BatchCard({ batch }: { batch: SendOnceBatch }) {
  return (
    <div className="rounded-xl border border-border bg-card/40">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <Split className="size-3.5 text-muted-foreground" />
        <span className="truncate text-xs font-medium">{batch.originalText}</span>
        <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
          {ageShort(batch.createdAt)}
        </span>
      </div>
      <div className="space-y-1.5 p-2">
        {batch.items.map((item) => (
          <PartRow key={item.partId} item={item} />
        ))}
        {batch.unassigned.map((part) => (
          <div
            key={part.partId}
            className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground"
          >
            <CircleDashed className="size-3.5 shrink-0" />
            <span className="truncate">{part.text}</span>
            <span className="ml-auto shrink-0">{part.reason ?? "Unassigned"}</span>
          </div>
        ))}
        {!batch.items.length && !batch.unassigned.length && (
          <p className="px-3 py-2 text-xs text-muted-foreground">Nothing was sent.</p>
        )}
      </div>
    </div>
  );
}

/**
 * Control page "Send once": one instruction across projects. It is split into a part per
 * project, every part can be edited or reassigned, and sending starts one tracked session per
 * part whose progress is followed here until each is done.
 */
export function SendOncePanel() {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects.filter((p) => !p.archivedAt), []);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<SendOncePreview | null>(null);
  const [openBatchId, setOpenBatchId] = useState<string | null>(null);

  const split = useMutation({
    mutationFn: () => client.orchestration.previewSendOnce(text),
    onSuccess: (next) => setPreview(next),
    onError: (e) => toast.error("Could not split the instruction", { description: e.message }),
  });
  const send = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error("Nothing to send");
      // Save the edits first: the server validates and normalises them, then sends exactly them.
      const saved = await client.orchestration.updateSendOncePreview(preview.id, preview.parts);
      const parts: SendOncePart[] = saved.parts.map((part) => ({
        id: part.id,
        projectId: part.projectId,
        projectName: part.projectName,
        text: part.text,
        title: part.title,
      }));
      return client.orchestration.sendOnce(saved.id, parts);
    },
    onSuccess: async (result) => {
      setPreview(null);
      setText("");
      setOpenBatchId(result.batchId);
      await queryClient.invalidateQueries({ queryKey: ["send-once-batches"] });
    },
    onError: (e) => toast.error("Could not send", { description: e.message }),
  });

  const batches = useQuery({
    queryKey: ["send-once-batches"],
    queryFn: () => client.orchestration.sendOnceBatches(),
    refetchInterval: 5_000,
  });
  const openBatch = useQuery({
    queryKey: ["send-once-batch", openBatchId],
    queryFn: () => client.orchestration.sendOnceBatch(openBatchId ?? ""),
    enabled: Boolean(openBatchId),
    // Follow the parts until every one is done, then stop polling.
    refetchInterval: (query) =>
      query.state.data?.items.every((item) => item.done) ? false : 2_000,
  });

  const editPart = (id: string, patch: Partial<SendOncePreviewPart>) =>
    setPreview((p) =>
      p
        ? { ...p, parts: p.parts.map((part) => (part.id === id ? { ...part, ...patch } : part)) }
        : p,
    );
  const assign = (id: string, projectId: string) => {
    const project = projects.find((p) => p.id === projectId);
    editPart(id, {
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      assigned: Boolean(project),
      reason: project ? null : "No project assigned",
    });
  };
  const removePart = (id: string) =>
    setPreview((p) =>
      p && p.parts.length > 1 ? { ...p, parts: p.parts.filter((part) => part.id !== id) } : p,
    );
  const addPart = () =>
    setPreview((p) =>
      p
        ? {
            ...p,
            parts: [
              ...p.parts,
              {
                id: newPartId(),
                projectId: null,
                projectName: null,
                text: "",
                title: null,
                assigned: false,
                reason: "No project assigned",
              },
            ],
          }
        : p,
    );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <section className="rounded-xl border border-border bg-card/40 p-3">
        <label htmlFor="send-once-text" className="text-sm font-medium">
          One instruction, every project it touches
        </label>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Name projects in the instruction and each part goes to its project. Edit the split before
          sending.
        </p>
        <Textarea
          id="send-once-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            "Example:\nStorefront: fix the checkout button\nBackend: add a retry to the payments endpoint"
          }
          className="mt-2 min-h-28"
        />
        <div className="mt-2 flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => split.mutate()}
            disabled={!text.trim() || split.isPending}
          >
            {split.isPending ? <Loader2 className="animate-spin" /> : <Split />}
            Preview split
          </Button>
          {preview && (
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
              Clear
            </Button>
          )}
        </div>
      </section>

      {preview && (
        <section className="rounded-xl border border-border bg-card/40">
          <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
            <span className="text-sm font-medium">Preview</span>
            <span className="text-xs text-muted-foreground">
              {preview.parts.length} {preview.parts.length === 1 ? "part" : "parts"} · edit anything
              before sending
            </span>
            <Button
              size="sm"
              className="ml-auto"
              onClick={() => send.mutate()}
              disabled={send.isPending || preview.parts.every((p) => !p.projectId)}
            >
              {send.isPending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              Send {preview.parts.filter((p) => p.projectId).length}
            </Button>
          </div>
          <div className="space-y-2 p-2">
            {preview.parts.map((part) => (
              <div key={part.id} className="rounded-lg border border-border bg-background/60 p-2">
                <div className="flex items-center gap-2">
                  <Select
                    value={part.projectId ?? UNASSIGNED}
                    onValueChange={(value) => assign(part.id, value === UNASSIGNED ? "" : value)}
                  >
                    <SelectTrigger size="sm" aria-label="Project for this part">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                      {projects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {!part.projectId && (
                    <span className="text-xs text-status-waiting">{part.reason}</span>
                  )}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="ml-auto text-muted-foreground"
                    aria-label="Remove part"
                    onClick={() => removePart(part.id)}
                    disabled={preview.parts.length === 1}
                  >
                    <X />
                  </Button>
                </div>
                <Textarea
                  value={part.text}
                  onChange={(e) => editPart(part.id, { text: e.target.value })}
                  aria-label={`Instruction for ${part.projectName ?? "this part"}`}
                  className="mt-2 min-h-16 text-[13px]"
                />
              </div>
            ))}
            <Button size="sm" variant="ghost" onClick={addPart}>
              <Plus /> Add part
            </Button>
          </div>
        </section>
      )}

      {openBatchId && (
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            Progress
            {openBatch.data && !openBatch.data.items.every((i) => i.done) && (
              <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
            )}
          </h2>
          {openBatch.data ? (
            <BatchCard batch={openBatch.data} />
          ) : (
            <p className="text-xs text-muted-foreground">Loading…</p>
          )}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Recent sends</h2>
        {batches.data?.batches.length ? (
          batches.data.batches.map((batch) => (
            <button
              key={batch.id}
              type="button"
              className="block w-full text-left"
              onClick={() => setOpenBatchId(batch.id)}
            >
              <BatchCard batch={batch} />
            </button>
          ))
        ) : (
          <p className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
            Nothing sent yet. Split an instruction above and send it; every part shows here until it
            is done.
          </p>
        )}
      </section>
    </div>
  );
}
