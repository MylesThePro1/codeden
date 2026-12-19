import type {
  CrossProjectChangePreview,
  Project,
  ProjectGroup,
  SendOncePart,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Loader2, Pencil, Plus, Split, Trash2, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { GroupSharing } from "./project-group-sharing";
import { BatchCard } from "./send-once";

/** One group on the Control page: its projects with status/needs-you and its cross-project changes. */
export function GroupCard({ group, projects }: { group: ProjectGroup; projects: Project[] }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(group.name);
  const [addId, setAddId] = useState("");
  const [brief, setBrief] = useState("");
  const [planned, setPlanned] = useState<CrossProjectChangePreview | null>(null);
  const [partTexts, setPartTexts] = useState<Record<string, string>>({});
  const [openBatchId, setOpenBatchId] = useState<string | null>(null);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["project-groups"] });
    await queryClient.invalidateQueries({ queryKey: ["project-group-status", group.id] });
  };
  const fail = (title: string) => (e: Error) => toast.error(title, { description: e.message });

  const status = useQuery({
    queryKey: ["project-group-status", group.id],
    queryFn: () => client.orchestration.projectGroupStatus(group.id),
    refetchInterval: 5_000,
  });
  const openBatch = useQuery({
    queryKey: ["send-once-batch", openBatchId],
    queryFn: () => client.orchestration.sendOnceBatch(openBatchId ?? ""),
    enabled: Boolean(openBatchId),
    // Follow the parts until every one is done, then stop polling (as in Send once).
    refetchInterval: (query) =>
      query.state.data?.items.every((item) => item.done) ? false : 2_000,
  });

  const rename = useMutation({
    mutationFn: () => client.orchestration.updateProjectGroup(group.id, { name: draftName.trim() }),
    onSuccess: async () => {
      setRenaming(false);
      await invalidate();
    },
    onError: fail("Could not rename the group"),
  });
  const removeGroup = useMutation({
    mutationFn: () => client.orchestration.deleteProjectGroup(group.id),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["project-group-status", group.id] });
      await queryClient.invalidateQueries({ queryKey: ["project-groups"] });
    },
    onError: fail("Could not delete the group"),
  });
  const add = useMutation({
    mutationFn: () => client.orchestration.addProjectToGroup(group.id, addId),
    onSuccess: async () => {
      setAddId("");
      await invalidate();
    },
    onError: fail("Could not add the project"),
  });
  const remove = useMutation({
    mutationFn: (projectId: string) =>
      client.orchestration.removeProjectFromGroup(group.id, projectId),
    onSuccess: invalidate,
    onError: fail("Could not remove the project"),
  });
  const preview = useMutation({
    mutationFn: () => client.orchestration.previewCrossProjectChange(group.id, brief.trim()),
    onSuccess: (next) => {
      setPlanned(next);
      setPartTexts(Object.fromEntries(next.preview.parts.map((p) => [p.id, p.text])));
    },
    onError: fail("Could not plan the cross-project change"),
  });
  const send = useMutation({
    mutationFn: async () => {
      if (!planned) throw new Error("Nothing to send");
      // Save the edits first: the server re-derives each part's title from its edited text
      // (as Send once does), so the session a part starts is titled by the edited text.
      const saved = await client.orchestration.updateSendOncePreview(
        planned.preview.id,
        planned.preview.parts.map((part) => ({
          ...part,
          text: (partTexts[part.id] ?? part.text).trim(),
        })),
      );
      const parts: SendOncePart[] = saved.parts.map((part) => ({
        id: part.id,
        projectId: part.projectId,
        projectName: part.projectName,
        text: part.text,
        title: part.title,
      }));
      return client.orchestration.sendCrossProjectChange(group.id, saved.id, parts);
    },
    onSuccess: async (result) => {
      setPlanned(null);
      setBrief("");
      setOpenBatchId(result.batchId);
      await invalidate();
    },
    onError: fail("Could not send the cross-project change"),
  });

  const view = status.data;
  const byId = new Map(projects.map((p) => [p.id, p]));
  const addable = projects.filter((p) => !group.projectIds.includes(p.id));
  const plannedParts = planned?.preview.parts ?? [];

  return (
    <section className="rounded-xl border border-border bg-card/40">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        {renaming ? (
          <>
            <Input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              aria-label="Group name"
              className="h-7 w-52"
            />
            <Button
              size="sm"
              onClick={() => rename.mutate()}
              disabled={!draftName.trim() || rename.isPending}
            >
              {rename.isPending ? <Loader2 className="animate-spin" /> : null}
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRenaming(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <span className="text-sm font-medium">{group.name}</span>
            {view && view.needsYouCount > 0 && (
              <span className="inline-flex items-center gap-1 text-xs text-status-waiting">
                <TriangleAlert className="size-3.5" />
                {view.needsYouCount} needs you
              </span>
            )}
            {view && view.workingCount > 0 && (
              <span className="text-xs text-muted-foreground">{view.workingCount} working</span>
            )}
            <span className="ml-auto flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
                aria-label="Rename group"
                onClick={() => {
                  setDraftName(group.name);
                  setRenaming(true);
                }}
              >
                <Pencil />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                className="text-muted-foreground"
                aria-label="Delete group"
                title="Delete the group (its projects and their work stay)"
                onClick={() => removeGroup.mutate()}
                disabled={removeGroup.isPending}
              >
                <Trash2 />
              </Button>
            </span>
          </>
        )}
      </div>

      <div className="space-y-1.5 p-2">
        {view ? (
          view.projects.map((entry) => {
            const working = entry.status
              ? entry.status.running.length + entry.status.queued.length
              : 0;
            const waiting = entry.status?.inbox.items[0];
            return (
              <div
                key={entry.projectId}
                className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background/60 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[13px] font-medium">{entry.projectName}</span>
                    {entry.archivedAt && (
                      <span className="shrink-0 text-2xs text-muted-foreground">archived</span>
                    )}
                    {entry.needsYouCount > 0 ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-waiting">
                        <TriangleAlert className="size-3.5" />
                        {entry.needsYouCount} needs you
                      </span>
                    ) : working > 0 ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {working} working
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground">idle</span>
                    )}
                  </div>
                  {waiting && (
                    <div className="truncate text-xs text-muted-foreground">{waiting.title}</div>
                  )}
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground"
                  aria-label={`Remove ${entry.projectName} from this group`}
                  title="Remove from the group (deletes no work, sessions or history)"
                  onClick={() => remove.mutate(entry.projectId)}
                  disabled={remove.isPending}
                >
                  <X />
                </Button>
              </div>
            );
          })
        ) : group.projectIds.length ? (
          group.projectIds.map((projectId) => (
            <div
              key={projectId}
              className="flex items-center gap-3 rounded-lg border border-border bg-background/60 px-3 py-2 text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate font-medium">
                {byId.get(projectId)?.name ?? projectId}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                className="shrink-0 text-muted-foreground"
                aria-label={`Remove ${byId.get(projectId)?.name ?? projectId} from this group`}
                title="Remove from the group (deletes no work, sessions or history)"
                onClick={() => remove.mutate(projectId)}
                disabled={remove.isPending}
              >
                <X />
              </Button>
            </div>
          ))
        ) : (
          <p className="px-3 py-2 text-xs text-muted-foreground">No projects in this group yet.</p>
        )}

        {addable.length > 0 && (
          <div className="flex items-center gap-2 px-1 pt-1">
            <Select value={addId} onValueChange={setAddId}>
              <SelectTrigger size="sm" aria-label="Project to add">
                <SelectValue placeholder="Add a project…" />
              </SelectTrigger>
              <SelectContent>
                {addable.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              onClick={() => add.mutate()}
              disabled={!addId || add.isPending}
            >
              {add.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
              Add
            </Button>
          </div>
        )}
      </div>

      <GroupSharing group={group} />

      <div className="border-t border-border/60 p-3">
        <label htmlFor={`brief-${group.id}`} className="text-xs font-medium">
          Cross-project change
        </label>
        <p className="mt-0.5 text-xs text-muted-foreground">
          One brief, one tracked part per project in the group. Each part is followed until done,
          like Send once below.
        </p>
        <Textarea
          id={`brief-${group.id}`}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          placeholder="Example: Update the shared header and bump the shared version in every project"
          className="mt-2 min-h-16 text-[13px]"
        />
        <div className="mt-2 flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => preview.mutate()}
            disabled={!brief.trim() || preview.isPending || !group.projectIds.length}
          >
            {preview.isPending ? <Loader2 className="animate-spin" /> : <Split />}
            Preview parts
          </Button>
          {planned && (
            <Button size="sm" variant="ghost" onClick={() => setPlanned(null)}>
              Clear
            </Button>
          )}
        </div>

        {planned && (
          <div className="mt-3 space-y-2">
            {plannedParts.map((part) => (
              <div key={part.id} className="rounded-lg border border-border bg-background/60 p-2">
                <div className="text-xs font-medium">{part.projectName ?? "Project"}</div>
                <Textarea
                  value={partTexts[part.id] ?? part.text}
                  onChange={(e) => setPartTexts((prev) => ({ ...prev, [part.id]: e.target.value }))}
                  aria-label={`Brief part for ${part.projectName ?? "this project"}`}
                  className="mt-1.5 min-h-14 text-[13px]"
                />
              </div>
            ))}
            <Button
              size="sm"
              onClick={() => send.mutate()}
              disabled={
                send.isPending || plannedParts.some((p) => !(partTexts[p.id] ?? p.text).trim())
              }
            >
              {send.isPending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              Send {plannedParts.length}
            </Button>
          </div>
        )}

        {openBatchId && (
          <div className="mt-3 space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-medium">
              Progress
              {openBatch.data && !openBatch.data.items.every((i) => i.done) && (
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
              )}
            </h3>
            {openBatch.data ? (
              <BatchCard batch={openBatch.data} />
            ) : (
              <p className="text-xs text-muted-foreground">Loading…</p>
            )}
          </div>
        )}

        {view && view.crossProjectBatches.length > 0 && (
          <div className="mt-3 space-y-2">
            <h3 className="text-xs font-medium">Sent from this group</h3>
            {view.crossProjectBatches.map((batch) => (
              <BatchCard key={batch.id} batch={batch} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
