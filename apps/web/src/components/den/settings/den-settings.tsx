import type { DenWorldId } from "@codeden/contracts";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { WorldSetting } from "../model/engine";
import { TutorialSetting } from "../tutorial/tutorial-setting";
import type { Instead } from "../use-world";
import { Factories } from "./factories";
import { InsteadNote } from "./instead-note";
import { WorldPicker } from "./world-picker";

export interface DenSettingsProps {
  world: DenWorldId | "plain";
  onWorld: (world: DenWorldId) => void;
  instead?: Instead | null;
  worldSettings: WorldSetting[];
  openFullApp: () => void;
  /** The introduction's example: it has no factories of the person's to set up. */
  example?: boolean;
  onReplay?: () => void;
  closePanel?: () => void;
}

/** What the cog holds, in this order: the world, its own switches, the factories, the way out. */
export function DenSettings({
  world,
  onWorld,
  instead,
  worldSettings,
  openFullApp,
  example = false,
  onReplay,
  closePanel,
}: DenSettingsProps) {
  /** One factory's whole settings fill the panel; everything else waits behind "Back". */
  const [all, setAll] = useState(false);
  return (
    <div className="space-y-7">
      {!all && instead && <InsteadNote key={instead.why} instead={instead} />}
      {!all && <WorldPicker world={world} onChoose={onWorld} />}
      {!all && worldSettings.length > 0 && (
        <div className="space-y-3">
          {worldSettings.map((setting) => (
            <WorldSwitch key={`${world}:${setting.id}`} setting={setting} />
          ))}
        </div>
      )}
      {!example && <Factories all={all} onAll={setAll} />}
      {!all && (
        <Button variant="outline" className="h-10 w-full" onClick={openFullApp}>
          Open full app <ArrowUpRight />
        </Button>
      )}
      {!all && onReplay && (
        <button
          type="button"
          className="-mt-4 min-h-10 w-full rounded-lg text-sm text-muted-foreground hover:text-foreground"
          onClick={onReplay}
        >
          Show the introduction again
        </button>
      )}
      {!all && !example && closePanel && <TutorialSetting onDone={closePanel} />}
    </div>
  );
}

function WorldSwitch({ setting }: { setting: WorldSetting }) {
  const [on, setOn] = useState(() => setting.get());
  const id = `den-setting-${setting.id}`;
  return (
    <div className="flex min-h-10 items-center justify-between gap-4">
      <label htmlFor={id} className="min-w-0">
        <span className="block text-sm font-medium">{setting.label}</span>
        {setting.hint && (
          <span className="block text-xs text-muted-foreground">{setting.hint}</span>
        )}
      </label>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={(next) => {
          setting.set(next);
          setOn(setting.get());
        }}
      />
    </div>
  );
}
