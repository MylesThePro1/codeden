import type { Project } from "@codeden/contracts";
import { useSnapshotData } from "@/lib/queries";
import { RowSwitch, SettingRow, useSettings } from "./settings-ui";

/** Providers whose sessions can start without the user's hooks and plugins. */
function useCoveredProviders(): string {
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const names = providers.filter((p) => p.capabilities.cleanSessions).map((p) => p.displayName);
  return names.length > 0 ? names.join(", ") : "none of the loaded providers";
}

/** Project page > Settings: start this project's sessions without hooks and plugins. */
export function ProjectCleanSessionsRow({ project }: { project: Project }) {
  const { settings, update } = useSettings();
  const covered = useCoveredProviders();
  return (
    <SettingRow
      label="Clean agent sessions"
      help={`Start sessions here without your personal hooks and plugins; the repository's own hooks are off too, also ones that guard something. Your instruction files and permission rules still apply. Works with: ${covered}. Applies to sessions started or resumed after a change.`}
    >
      <RowSwitch
        aria-label="Clean agent sessions"
        checked={settings.cleanSessions[project.id] ?? false}
        onCheckedChange={(on) => update({ cleanSessions: { [project.id]: on } })}
      />
    </SettingRow>
  );
}
