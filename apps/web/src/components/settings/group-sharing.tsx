import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useProjectActions } from "@/lib/project-actions";
import { useSnapshot } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

/**
 * Settings > General: per project, whether it takes part in its groups' shared skills and
 * memory (#199). Both are on by default; a group shares nothing until its own switches are on
 * (Control page), so this only lets a project decline. It never overrides the model data use
 * setting above: memory from another project is still withheld from a may-train model when
 * that project blocks may-train models.
 */
export function GroupSharingSettings() {
  const projects = useSnapshot().data?.projects;
  const { setGroupSharing } = useProjectActions();
  return (
    <SettingsSection
      title="Project group sharing"
      description="Take part in a group's shared skills and memory — on by default, per project."
      hint="A group shares only after you turn sharing on for it on the Control page. Opting a project out here leaves its group, together view and cross-project changes as they are; sessions opened from now on get nothing from that store. The model data use setting above still applies to every shared entry, checked when a session reads it."
    >
      {projects === undefined ? (
        <div className="px-4 py-3.5" role="status" aria-label="Loading projects">
          <Skeleton className="h-4 w-1/3" />
        </div>
      ) : projects.length === 0 ? (
        <p className="px-4 py-3.5 text-2xs text-muted-foreground">
          Add a project to choose this per project.
        </p>
      ) : (
        projects.map((project) => (
          <SettingRow
            key={project.id}
            label={project.name}
            help={
              project.groupSharing.skills && project.groupSharing.memory
                ? "Takes part in both stores when its group shares them."
                : `Opted out of ${[
                    project.groupSharing.skills ? null : "skills",
                    project.groupSharing.memory ? null : "memory",
                  ]
                    .filter(Boolean)
                    .join(" and ")} from its groups.`
            }
          >
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                Skills
                <Switch
                  aria-label={`Take part in shared skills for ${project.name}`}
                  checked={project.groupSharing.skills}
                  onCheckedChange={(skills) => void setGroupSharing(project, { skills })}
                />
              </span>
              <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                Memory
                <Switch
                  aria-label={`Take part in shared memory for ${project.name}`}
                  checked={project.groupSharing.memory}
                  onCheckedChange={(memory) => void setGroupSharing(project, { memory })}
                />
              </span>
            </div>
          </SettingRow>
        ))
      )}
    </SettingsSection>
  );
}
