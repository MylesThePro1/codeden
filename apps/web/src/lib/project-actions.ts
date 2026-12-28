import type { Project, ProjectExecutionBackend, Snapshot } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { useClient } from "./api";
import { moveWithinGroup, restoreOrder, withOrder, withPinned } from "./project-order";
import { snapshotKey } from "./queries";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A project's own defaults for new sessions (#261); see `setSessionDefaults`. */
export type ProjectSessionDefaults =
  | Pick<Project, "defaultProvider" | "defaultModel" | "defaultEffort" | "defaultSpeed">
  | Pick<Project, "autonomy">;

/**
 * Pin, unpin, reorder, archive and permanently delete projects (§13, #182), set their defaults
 * for new sessions, and turn `CI=true` in their agent sessions on or off (§4.2). Other than
 * archiving and deleting, changes apply to the snapshot at once and are rolled back with a
 * toast if the server rejects them; the server's event then confirms them.
 */
export function useProjectActions() {
  const client = useClient();
  const queryClient = useQueryClient();

  return useMemo(() => {
    const projects = () => queryClient.getQueryData<Snapshot>(snapshotKey)?.projects ?? [];
    const setProjects = (change: (list: Project[]) => Project[]) =>
      queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
        s ? { ...s, projects: change(s.projects) } : s,
      );

    async function optimistic(
      change: (list: Project[]) => Project[],
      save: () => Promise<unknown>,
      failure: string,
    ): Promise<boolean> {
      const before = projects();
      setProjects(change);
      try {
        await save();
        return true;
      } catch (error) {
        setProjects((list) => restoreOrder(list, before));
        toast.error(failure, { description: message(error) });
        return false;
      }
    }

    const reorder = (projectIds: string[]) =>
      optimistic(
        (list) => withOrder(list, projectIds),
        () => client.reorderProjects(projectIds),
        "Couldn't save the project order",
      );

    return {
      setPinned: (project: Project, pinned: boolean) =>
        optimistic(
          (list) => withPinned(list, project.id, pinned),
          () => client.updateProject(project.id, { pinned }),
          pinned ? `Couldn't pin ${project.name}` : `Couldn't unpin ${project.name}`,
        ),
      /**
       * The project's defaults for new sessions: provider, model and effort (set together, since
       * a model id belongs to its provider) and permissions. Null falls back to Settings.
       */
      setSessionDefaults: async (project: Project, patch: ProjectSessionDefaults) => {
        const set = (
          value: Partial<
            Pick<
              Project,
              "defaultProvider" | "defaultModel" | "defaultEffort" | "defaultSpeed" | "autonomy"
            >
          >,
        ) => setProjects((list) => list.map((p) => (p.id === project.id ? { ...p, ...value } : p)));
        set(patch);
        try {
          await client.updateProject(project.id, patch);
          return true;
        } catch (error) {
          const { defaultProvider, defaultModel, defaultEffort, defaultSpeed, autonomy } = project;
          set({ defaultProvider, defaultModel, defaultEffort, defaultSpeed, autonomy });
          toast.error(`Couldn't change ${project.name}'s session defaults`, {
            description: message(error),
          });
          return false;
        }
      },
      setQueueOnOverlap: async (project: Project, queueOnOverlap: boolean) => {
        const set = (value: boolean) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, queueOnOverlap: value } : p)),
          );
        set(queueOnOverlap);
        try {
          await client.updateProject(project.id, { queueOnOverlap });
          return true;
        } catch (error) {
          set(project.queueOnOverlap ?? false);
          toast.error(`Couldn't change ${project.name}'s overlap policy`, {
            description: message(error),
          });
          return false;
        }
      },
      setAgentCiEnv: async (project: Project, agentCiEnv: boolean) => {
        const set = (value: boolean) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, agentCiEnv: value } : p)),
          );
        set(agentCiEnv);
        try {
          await client.updateProject(project.id, { agentCiEnv });
          return true;
        } catch (error) {
          set(project.agentCiEnv);
          toast.error(`Couldn't change ${project.name}'s agent environment`, {
            description: message(error),
          });
          return false;
        }
      },
      setBlockTrainingModels: async (project: Project, blockTrainingModels: boolean) => {
        const set = (value: boolean) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, blockTrainingModels: value } : p)),
          );
        set(blockTrainingModels);
        try {
          await client.updateProject(project.id, { blockTrainingModels });
          return true;
        } catch (error) {
          set(project.blockTrainingModels);
          toast.error(`Couldn't change ${project.name}'s model policy`, {
            description: message(error),
          });
          return false;
        }
      },
      /**
       * Opt this project in or out of its groups' shared skills/memory (#199). The group opts
       * in; this only declines, and never overrides the model data policy above.
       */
      setGroupSharing: async (project: Project, patch: Partial<Project["groupSharing"]>) => {
        const value = { ...project.groupSharing, ...patch };
        const set = (v: typeof value) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, groupSharing: v } : p)),
          );
        set(value);
        try {
          await client.updateProject(project.id, { groupSharing: patch });
          return true;
        } catch (error) {
          set(project.groupSharing);
          toast.error(`Couldn't change ${project.name}'s group sharing`, {
            description: message(error),
          });
          return false;
        }
      },
      /** Where the project's new agent sessions run (`Project.execution`); refused with a toast. */
      setExecutionBackend: async (project: Project, backend: ProjectExecutionBackend) => {
        const set = (value: ProjectExecutionBackend) =>
          setProjects((list) =>
            list.map((p) => (p.id === project.id ? { ...p, execution: { backend: value } } : p)),
          );
        set(backend);
        try {
          await client.updateProject(project.id, { execution: { backend } });
          return true;
        } catch (error) {
          set(project.execution?.backend ?? "local");
          toast.error(`Couldn't change where ${project.name}'s sessions run`, {
            description: message(error),
          });
          return false;
        }
      },
      /**
       * Archive a project: it leaves the list here once the server has archived it (the
       * `project.archived` event says the same). Adding its folder again restores it.
       */
      archive: async (project: Project) => {
        try {
          await client.archiveProject(project.id);
        } catch (error) {
          toast.error(`Couldn't archive ${project.name}`, { description: message(error) });
          return false;
        }
        setProjects((list) => list.filter((p) => p.id !== project.id));
        toast.success(`${project.name} archived`, {
          description: "Add its folder again to bring it back.",
        });
        return true;
      },
      /**
       * Permanently delete the project's folder, then archive its record (#182). The dialog
       * has already shown the exact path and asked for the name; a failure keeps it open so
       * the server's reason (including a partial deletion) stays readable.
       */
      deleteFolder: async (project: Project, confirmation: string) => {
        try {
          await client.deleteProjectFolder(project.id, confirmation);
        } catch (error) {
          toast.error(`Couldn't delete ${project.name}'s folder`, { description: message(error) });
          return false;
        }
        setProjects((list) => list.filter((p) => p.id !== project.id));
        toast.success(`${project.name} and its folder deleted`, {
          description:
            "The files are gone for good. CodeDen archived the project's session history.",
        });
        return true;
      },
      reorder,
      /** Move a project to position `to` within its group (pinned or not). */
      moveTo: async (projectId: string, to: number) => {
        const ids = moveWithinGroup(projects(), projectId, to);
        return ids ? reorder(ids) : false;
      },
    };
  }, [client, queryClient]);
}
