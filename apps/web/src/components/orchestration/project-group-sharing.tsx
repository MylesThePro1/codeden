import type { GroupMemoryEntry, ProjectGroup } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";

const STATE_LABEL: Record<GroupMemoryEntry["state"], string> = {
  staged: "waiting for review",
  shared: "shared",
  rejected: "rejected",
};

/**
 * A group's sharing (#199): the opt-in switches for skills and memory, the skills it hands to
 * member agent sessions, and its memory entries, reviewed here before any project's session
 * can read them. Entries are attributed to the project that wrote them; a session on a model
 * that may train reads only what each source project's policy allows, at read time.
 */
export function GroupSharing({ group }: { group: ProjectGroup }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [skillName, setSkillName] = useState("");
  const [skillDescription, setSkillDescription] = useState("");
  const [skillBody, setSkillBody] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["project-groups"] });
  };
  const fail = (title: string) => (e: Error) => toast.error(title, { description: e.message });

  const memory = useQuery({
    queryKey: ["project-group-memory", group.id],
    queryFn: () => client.orchestration.projectGroupMemory(group.id),
  });

  const share = useMutation({
    mutationFn: (patch: Parameters<typeof client.orchestration.updateProjectGroup>[1]) =>
      client.orchestration.updateProjectGroup(group.id, patch),
    onSuccess: invalidate,
    onError: fail("Could not change the group's sharing"),
  });
  const addSkill = useMutation({
    mutationFn: () =>
      client.orchestration.updateProjectGroup(group.id, {
        skills: [
          ...group.skills,
          {
            name: skillName.trim(),
            description: skillDescription.trim(),
            body: skillBody,
          },
        ],
      }),
    onSuccess: async () => {
      setSkillName("");
      setSkillDescription("");
      setSkillBody("");
      await invalidate();
    },
    onError: fail("Could not add the skill"),
  });
  const removeSkill = useMutation({
    mutationFn: (name: string) =>
      client.orchestration.updateProjectGroup(group.id, {
        skills: group.skills.filter((s) => s.name !== name),
      }),
    onSuccess: invalidate,
    onError: fail("Could not remove the skill"),
  });
  const stage = useMutation({
    mutationFn: () =>
      client.orchestration.stageGroupMemory(group.id, { kind: "fact", text: memoryText.trim() }),
    onSuccess: async () => {
      setMemoryText("");
      await queryClient.invalidateQueries({ queryKey: ["project-group-memory", group.id] });
    },
    onError: fail("Could not stage the entry"),
  });
  const saveEdit = useMutation({
    mutationFn: () =>
      client.orchestration.updateGroupMemoryEntry(group.id, editing?.id ?? "", editing?.text ?? ""),
    onSuccess: async () => {
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["project-group-memory", group.id] });
    },
    onError: fail("Could not edit the entry"),
  });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "share" | "reject" }) =>
      client.orchestration.decideGroupMemoryEntry(group.id, id, decision),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["project-group-memory", group.id] }),
    onError: fail("Could not review the entry"),
  });
  const removeEntry = useMutation({
    mutationFn: (id: string) => client.orchestration.deleteGroupMemoryEntry(group.id, id),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["project-group-memory", group.id] }),
    onError: fail("Could not delete the entry"),
  });

  const entries = memory.data?.entries ?? [];

  return (
    <div className="space-y-3 border-t border-border/60 p-3">
      <div>
        <h3 className="text-xs font-medium">Group sharing</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Opt-in, per group: nothing is shared until you turn it on, and a project can opt out in
          Settings → General. Shared content reaches only member projects' sessions, and memory only
          what each source project's model data policy allows.
        </p>
      </div>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span>Share the group's skills with member agent sessions</span>
        <Switch
          aria-label={`Share ${group.name}'s skills`}
          checked={group.sharing.skills}
          onCheckedChange={(skills) => share.mutate({ sharing: { skills } })}
        />
      </div>
      {group.sharing.skills && (
        <div className="space-y-2 rounded-lg border border-border bg-background/60 p-2">
          {group.skills.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No skills yet. A project's own skill of the same name wins.
            </p>
          ) : (
            group.skills.map((skill) => (
              <div key={skill.name} className="flex min-w-0 items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-medium">{skill.name}</span>
                <span className="min-w-0 flex-[2] truncate text-muted-foreground">
                  {skill.description}
                </span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${skill.name}`}
                  onClick={() => removeSkill.mutate(skill.name)}
                  disabled={removeSkill.isPending}
                >
                  <X />
                </Button>
              </div>
            ))
          )}
          <div className="grid gap-1.5 sm:grid-cols-2">
            <Input
              value={skillName}
              onChange={(e) => setSkillName(e.target.value)}
              placeholder="skill-name (lowercase, hyphens)"
              aria-label="Skill name"
              className="h-7 text-xs"
            />
            <Input
              value={skillDescription}
              onChange={(e) => setSkillDescription(e.target.value)}
              placeholder="When to use it"
              aria-label="Skill description"
              className="h-7 text-xs"
            />
          </div>
          <Textarea
            value={skillBody}
            onChange={(e) => setSkillBody(e.target.value)}
            placeholder="The skill's instructions (Markdown)"
            aria-label="Skill instructions"
            className="min-h-12 text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => addSkill.mutate()}
            disabled={!skillName.trim() || !skillDescription.trim() || addSkill.isPending}
          >
            {addSkill.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
            Add skill
          </Button>
        </div>
      )}
      <div className="flex items-center justify-between gap-3 text-xs">
        <span>Share reviewed memory entries between member projects' sessions</span>
        <Switch
          aria-label={`Share ${group.name}'s memory`}
          checked={group.sharing.memory}
          onCheckedChange={(memory) => share.mutate({ sharing: { memory } })}
        />
      </div>
      {group.sharing.memory && (
        <div className="space-y-2 rounded-lg border border-border bg-background/60 p-2">
          {memory.isLoading ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : entries.length === 0 ? (
            <p className="text-xs text-muted-foreground">No memory entries yet.</p>
          ) : (
            entries.map((entry) => (
              <div key={entry.id} className="space-y-1 rounded-md border border-border/60 p-2">
                <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                  <span className="rounded bg-muted px-1.5 py-0.5">{entry.kind}</span>
                  <span>{STATE_LABEL[entry.state]}</span>
                  <span className="truncate">
                    {entry.sourceProjectId
                      ? `from project ${entry.sourceProjectId}`
                      : "from the user"}
                  </span>
                  <span className="ml-auto flex items-center gap-1">
                    {entry.state === "staged" && (
                      <>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Edit this entry"
                          onClick={() => setEditing({ id: entry.id, text: entry.text })}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Share this entry"
                          onClick={() => decide.mutate({ id: entry.id, decision: "share" })}
                          disabled={decide.isPending}
                        >
                          <Check />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Reject this entry"
                          onClick={() => decide.mutate({ id: entry.id, decision: "reject" })}
                          disabled={decide.isPending}
                        >
                          <X />
                        </Button>
                      </>
                    )}
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Delete this entry"
                      onClick={() => removeEntry.mutate(entry.id)}
                      disabled={removeEntry.isPending}
                    >
                      <Trash2 />
                    </Button>
                  </span>
                </div>
                {editing?.id === entry.id ? (
                  <div className="flex items-end gap-2">
                    <Textarea
                      value={editing.text}
                      onChange={(e) => setEditing({ id: entry.id, text: e.target.value })}
                      aria-label="Entry text"
                      className="min-h-10 text-xs"
                    />
                    <Button
                      size="sm"
                      onClick={() => saveEdit.mutate()}
                      disabled={!editing.text.trim() || saveEdit.isPending}
                    >
                      Save
                    </Button>
                  </div>
                ) : (
                  <p
                    className={`text-xs whitespace-pre-wrap ${entry.state === "rejected" ? "text-muted-foreground line-through" : ""}`}
                  >
                    {entry.text}
                  </p>
                )}
              </div>
            ))
          )}
          <Textarea
            value={memoryText}
            onChange={(e) => setMemoryText(e.target.value)}
            placeholder="Stage an entry for review (a fact, decision, open thread or file pointer)"
            aria-label="New memory entry"
            className="min-h-10 text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => stage.mutate()}
            disabled={!memoryText.trim() || stage.isPending}
          >
            {stage.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
            Stage entry
          </Button>
        </div>
      )}
    </div>
  );
}
