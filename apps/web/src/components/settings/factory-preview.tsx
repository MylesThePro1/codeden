import { Switch } from "@/components/ui/switch";
import { SettingRow, SettingsSection, useSettings } from "./settings-ui";

/**
 * Settings › General: the factory's app preview and whether it moves your own checkout
 * (`settings.factory.appPreview`, `checkoutFollows`). Both start off. Only the computer
 * running CodeDen can change them.
 */
export function FactoryPreviewSettingsSection() {
  const { settings, update } = useSettings();
  const { appPreview, checkoutFollows } = settings.factory;
  return (
    <SettingsSection
      title="Factory app preview"
      description="Runs a merged factory project's app on this computer, after you review and start its launch commands. Off until you turn it on. Only the computer running CodeDen can change these."
    >
      <SettingRow
        label="App preview"
        help="When on, each factory merge fetches the merged default branch into a separate preview copy, and you can start the app from the factory page. When off, a merge fetches nothing for the preview and it can't be started."
      >
        <Switch
          aria-label="Factory app preview"
          checked={appPreview}
          onCheckedChange={(v) => update({ factory: { appPreview: v } })}
        />
      </SettingRow>
      <SettingRow
        label="Move my checkout with each merge"
        help="When on, the preview also fast-forwards your own checkout of the default branch after each factory merge, if it is clean and on that branch. When off, only the preview's copy follows the merges."
      >
        <Switch
          aria-label="Move my checkout with each merge"
          checked={checkoutFollows}
          disabled={!appPreview}
          onCheckedChange={(v) => update({ factory: { checkoutFollows: v } })}
        />
      </SettingRow>
    </SettingsSection>
  );
}
