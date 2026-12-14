import type { ProviderInfo, Role } from "@codeden/contracts";
import { ModelListEditor } from "@/components/common/model-list-editor";
import { useSettings } from "./settings-ui";

/**
 * A role's ordered models (`settings.providers.<role>.models`): tried in this order when the
 * role's current model is at its usage limit or unavailable. The role's own default is set
 * above; this list comes after it.
 */
export function RoleModelList({ role, providers }: { role: Role; providers: ProviderInfo[] }) {
  const { settings, update } = useSettings();
  return (
    <ModelListEditor
      value={settings.providers[role].models}
      onChange={(models) => update({ providers: { [role]: { models } } })}
      providers={providers}
      emptyText="None: the provider's other models are tried first, then another provider."
    />
  );
}
