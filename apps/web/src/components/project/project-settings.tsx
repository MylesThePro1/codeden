import type { AutonomyLevel, Project, ProviderInfo } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { ModelListEditor } from "@/components/common/model-list-editor";
import { PickerFooterChoice } from "@/components/composer/model-picker/footer";
import { ModelPicker } from "@/components/composer/model-picker/model-picker";
import {
  RowSwitch,
  Segmented,
  SettingRow,
  SettingsSection,
  useSettings,
} from "@/components/settings/settings-ui";
import { ProjectCleanSessionsRow } from "@/components/settings/clean-sessions";
import { ProjectTokenSaverRow } from "@/components/settings/token-saver";
import { AUTONOMY, AUTONOMY_LEVELS } from "@/components/thread/autonomy";
import { useUnrestrictedConfirm } from "@/components/thread/unrestricted-confirm";
import { useProjectActions } from "@/lib/project-actions";
import { useSnapshotData } from "@/lib/queries";
import { SessionsKeepingLevel } from "./sessions-keeping-level";

const SETTINGS_DEFAULT = "default";

/**
 * Project page > Settings: what new sessions in this project start with (#261). The default
 * agent (provider, model and effort) and permissions override Settings for this project; the
 * New session draft starts from them, and a pick there still wins. Sessions that exist keep the
 * permissions they have (§11.2), so the ones on another level are named, with a button that
 * applies the project's level to them (`SessionsKeepingLevel`).
 */
export function ProjectSettings({ project }: { project: Project }) {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const globalAutonomy = useSnapshotData<AutonomyLevel>((s) => s.settings.autonomy.default, "auto");
  const { setSessionDefaults, setQueueOnOverlap } = useProjectActions();
  const level = project.autonomy ?? globalAutonomy;
  const { choose, dialog } = useUnrestrictedConfirm();
  const inherits = project.defaultProvider === null;
  const toSettings = (
    <Link
      to="/settings/$section"
      params={{ section: "providers" }}
      className="underline underline-offset-2 hover:text-foreground"
    >
      Settings → Providers → Coding agents
    </Link>
  );

  return (
    <SettingsSection
      title="New sessions"
      description="What sessions you start in this project begin with. You can still pick something else in each new session."
    >
      <SettingRow
        label="Default agent"
        help={
          inherits ? (
            <>Not set: new sessions use {toSettings}.</>
          ) : (
            <>Used instead of {toSettings} for this project.</>
          )
        }
      >
        <div className="rounded-lg border border-border px-1 py-0.5" data-testid="project-agent">
          <ModelPicker
            providers={providers}
            projectId={project.id}
            align="end"
            placeholder="Settings default"
            value={
              inherits
                ? null
                : {
                    provider: project.defaultProvider as string,
                    model: project.defaultModel,
                    effort: project.defaultEffort,
                    speed: project.defaultSpeed ?? null,
                  }
            }
            onChange={(next) =>
              void setSessionDefaults(project, {
                defaultProvider: next.provider,
                defaultModel: next.model,
                defaultEffort: next.effort,
                defaultSpeed: next.speed ?? null,
              })
            }
            footer={(close) => (
              <PickerFooterChoice
                active={inherits}
                onClick={() => {
                  void setSessionDefaults(project, {
                    defaultProvider: null,
                    defaultModel: null,
                    defaultEffort: null,
                    defaultSpeed: null,
                  });
                  close();
                }}
              >
                Settings default: Coding agents in Settings
              </PickerFooterChoice>
            )}
          />
        </div>
      </SettingRow>
      <SettingRow
        label="Models in order"
        help="Tried one after another when a model is at its usage limit. A project's list replaces the one in Settings → Providers."
        stacked
      >
        <ProjectModelLists project={project} providers={providers} />
      </SettingRow>
      <SettingRow
        label="Permissions"
        help={`What new sessions start with. Default: ${AUTONOMY[globalAutonomy].short}, from Settings → Permissions.`}
        stacked
      >
        <Segmented<AutonomyLevel | typeof SETTINGS_DEFAULT>
          value={project.autonomy ?? SETTINGS_DEFAULT}
          onChange={(v) => {
            if (v === SETTINGS_DEFAULT) {
              void setSessionDefaults(project, { autonomy: null });
              return;
            }
            choose(v, (level) => void setSessionDefaults(project, { autonomy: level }));
          }}
          options={[
            { value: SETTINGS_DEFAULT, label: "Default" },
            ...AUTONOMY_LEVELS.map((level) => ({
              value: level,
              label: AUTONOMY[level].short,
              ...(level === "unrestricted"
                ? { className: "text-status-failed", title: AUTONOMY[level].description }
                : {}),
            })),
          ]}
        />
        {dialog}
        <SessionsKeepingLevel projectId={project.id} level={level} />
      </SettingRow>
      <SettingRow
        label="Queue overlapping starts"
        help={
          project.queueOnOverlap
            ? "A new session whose issue or scope paths overlap a live session waits in the queue until the holder finishes."
            : "A new session whose issue or scope paths overlap a live session starts with a warning naming the holder and shared paths."
        }
      >
        <RowSwitch
          aria-label={`Queue ${project.name}'s overlapping session starts`}
          checked={project.queueOnOverlap ?? false}
          onCheckedChange={(on) => void setQueueOnOverlap(project, on)}
        />
      </SettingRow>
      <ProjectTokenSaverRow project={project} />
      <ProjectCleanSessionsRow project={project} />
    </SettingsSection>
  );
}

/** A project's ordered models per role, kept in `settings.providers.projectModels`. */
function ProjectModelLists({
  project,
  providers,
}: {
  project: Project;
  providers: ProviderInfo[];
}) {
  const { settings, update } = useSettings();
  const lists = settings.providers.projectModels[project.id];
  const rows = [
    { role: "pm", label: "Project manager" },
    { role: "agent", label: "Agent sessions" },
  ] as const;
  return (
    <div className="space-y-3">
      {rows.map(({ role, label }) => (
        <div key={role}>
          <div className="mb-1 text-2xs font-medium text-muted-foreground">{label}</div>
          <ModelListEditor
            value={lists?.[role] ?? []}
            onChange={(models) =>
              update({ providers: { projectModels: { [project.id]: { [role]: models } } } })
            }
            providers={providers}
            emptyText="None: the list in Settings → Providers is used."
          />
        </div>
      ))}
    </div>
  );
}
