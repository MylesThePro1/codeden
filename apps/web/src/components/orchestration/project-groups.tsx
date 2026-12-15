import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { useSnapshotData } from "@/lib/queries";
import { GroupCard } from "./project-group-card";

/**
 * Control page project groups (#34): the owner's organisation of related projects. Each group
 * shows its projects together with their status and needs-you counts, and a cross-project
 * change can be planned from it — one brief in, one tracked part per project out, sent and
 * followed through the same Send once tracking as the panel below.
 */
export function ProjectGroupsPanel() {
  const client = useClient();
  const queryClient = useQueryClient();
  const projects = useSnapshotData((s) => s.projects.filter((p) => !p.archivedAt), []);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const groups = useQuery({
    queryKey: ["project-groups"],
    queryFn: () => client.orchestration.projectGroups(),
  });
  const create = useMutation({
    mutationFn: () =>
      client.orchestration.createProjectGroup({
        name: name.trim(),
        projectIds: projects.filter((p) => picked.has(p.id)).map((p) => p.id),
      }),
    onSuccess: async () => {
      setName("");
      setPicked(new Set());
      await queryClient.invalidateQueries({ queryKey: ["project-groups"] });
    },
    onError: (e) => toast.error("Could not create the group", { description: e.message }),
  });

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 pb-0">
      <section className="rounded-xl border border-border bg-card/40 p-3">
        <h2 className="text-sm font-medium">Project groups</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Related projects together, with each one&apos;s status and anything waiting on you. Groups
          are your organisation only: they change nothing about how a project runs, and removing a
          project from a group deletes no work in it.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="New group name"
            aria-label="New group name"
            className="h-8 w-56"
          />
          <Button
            size="sm"
            onClick={() => create.mutate()}
            disabled={!name.trim() || create.isPending}
          >
            {create.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
            Create group
          </Button>
        </div>
        {projects.length > 0 && (
          <div className="mt-2 flex max-h-36 flex-wrap gap-x-4 gap-y-1.5 overflow-y-auto scroll-thin">
            {projects.map((project) => (
              <label
                key={project.id}
                className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
              >
                <input
                  type="checkbox"
                  checked={picked.has(project.id)}
                  onChange={() => toggle(project.id)}
                  className="size-3.5 accent-primary"
                />
                {project.name}
              </label>
            ))}
          </div>
        )}
      </section>

      {groups.data?.groups.length ? (
        groups.data.groups.map((group) => (
          <GroupCard key={group.id} group={group} projects={projects} />
        ))
      ) : (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
          No groups yet. Create one above to see related projects together and plan a change across
          them.
        </p>
      )}
    </div>
  );
}
