import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useProjectActions } from "@/lib/project-actions";
import { useSnapshot } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

/**
 * Settings > General: per project, whether open/free models that may train on what they are
 * sent may run on it (#81, `Project.blockTrainingModels`, read the other way). Off by default
 * — repository visibility is not stored, so every project is treated as private (and blocks
 * such models) until its owner explicitly opts in here.
 */
export function ModelDataPolicySettings() {
  const projects = useSnapshot().data?.projects;
  const { setBlockTrainingModels } = useProjectActions();
  return (
    <SettingsSection
      title="Model data use"
      description="Allow open/free models on private projects — off by default."
      hint="Warning: some models may train on the prompts and code they are given. The model picker labels each model may train, no training, or unknown (unstated); unknown is shown as unknown and is not blocked. With this off — the default, since CodeDen does not store whether a repository is public — a session cannot start or switch to a model that may train, the picker marks it blocked, and automatic provider and model switching (factory, failover) skips it. Turn it on only for a project whose data you are happy to let those models' providers use for training: a session that runs on such a model is then recorded on the session and logged on the server (project, model and provider only)."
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
                ? "Open/free models are blocked. Their providers may train on what they are sent, so sessions here cannot run on them."
                : "Warning: open/free models may run here, and their providers may use what they are sent for training. Such runs are recorded on the session and logged."
            }
          >
            <Switch
              aria-label={`Allow open/free models on private projects for ${project.name}`}
              checked={!project.blockTrainingModels}
              onCheckedChange={(on) => void setBlockTrainingModels(project, !on)}
            />
          </SettingRow>
        ))
      )}
    </SettingsSection>
  );
}
