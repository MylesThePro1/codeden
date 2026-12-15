import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useProjectActions } from "@/lib/project-actions";
import { useSnapshot } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

/**
 * Settings > General: per project, whether models that may train on what they are sent are
 * blocked (#10, `Project.blockTrainingModels`). On by default — repository visibility is not
 * stored, so every project is treated as private until its owner turns this off.
 */
export function ModelDataPolicySettings() {
  const projects = useSnapshot().data?.projects;
  const { setBlockTrainingModels } = useProjectActions();
  return (
    <SettingsSection
      title="Model data use"
      description="Block models that may train on what this project's sessions send them."
      hint="Some models may train on the prompts and code they are given. The model picker labels each model may train, no training, or unknown (unstated); unknown is shown as unknown and is not blocked. With this on — the default, since CodeDen does not store whether a repository is public — a session cannot start or switch to a model that may train, automatic provider and model switching skips it, and a send is refused with a warning when its model newly starts training. Turn it off only for a project you are happy to send to such a model."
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
              project.blockTrainingModels
                ? "Models that may train are blocked."
                : "Models that may train are allowed."
            }
          >
            <Switch
              aria-label={`Block models that may train for ${project.name}`}
              checked={project.blockTrainingModels}
              onCheckedChange={(on) => void setBlockTrainingModels(project, on)}
            />
          </SettingRow>
        ))
      )}
    </SettingsSection>
  );
}
