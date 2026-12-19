import type { IosStageId, IosStageState, IosToolchainReport } from "@codeden/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useIosToolchain, useRefreshIosToolchain } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

const STATE_LABEL: Record<IosToolchainReport["iosBuild"], string> = {
  xcode: "Xcode",
  xtool: "xtool",
  "swift-only": "Swift only",
  unavailable: "Unavailable",
};

const STATE_CLASS: Record<IosToolchainReport["iosBuild"], string> = {
  xcode: "text-status-done",
  xtool: "text-status-done",
  "swift-only": "text-status-waiting",
  unavailable: "text-muted-foreground",
};

const STAGE_LABEL: Record<IosStageId, string> = {
  toolchain: "Toolchain",
  project: "Project",
  diagnostics: "Diagnostics",
  build: "Build",
  test: "Test",
  simulator: "Simulator",
  device: "Device",
  signing: "Signing",
  debugging: "Debugging",
  resources: "Resources",
  archive: "Archive",
  distribute: "Distribute",
  ci: "CI",
  profiling: "Profiling",
};

const STAGE_STATE_CLASS: Record<IosStageState, string> = {
  ready: "text-status-done",
  external: "text-status-done",
  partial: "text-status-waiting",
  missing: "text-status-waiting",
  planned: "text-muted-foreground",
  unavailable: "text-muted-foreground",
};

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
      {children}
    </span>
  );
}

/** The 14 stages, each with its state and the exact reasons behind it. */
function StageList({ report }: { report: IosToolchainReport }) {
  return (
    <ul className="mt-2 space-y-1 text-2xs">
      {report.stages.map((stage) => (
        <li key={stage.id} className="text-muted-foreground">
          <span className="inline-block w-20 font-medium text-foreground/80">
            {STAGE_LABEL[stage.id]}
          </span>{" "}
          <span className={STAGE_STATE_CLASS[stage.state]}>{stage.state}</span>
          {stage.reasons.length > 0 && (
            <span> · {stage.reasons.map((reason) => reason.detail).join(" · ")}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** This host's report: the verdict, the key probes, and the stage matrix. */
function ReportRow({ report }: { report: IosToolchainReport }) {
  const { tools } = report;
  const where = (source: "native" | "wsl" | null) => (source === "wsl" ? " (WSL)" : "");
  const xcode =
    tools.xcode.state === "xcode"
      ? `Xcode ${tools.xcode.version ?? ""}`.trim()
      : tools.xcode.state === "not-found"
        ? null
        : `Xcode: ${tools.xcode.state}`;
  const swift = tools.swift.found
    ? `Swift ${tools.swift.version ?? "?"}${where(tools.swift.source)}`
    : "no Swift";
  const xtool = tools.xtool.found
    ? `${tools.xtool.version ?? "xtool"}${where(tools.xtool.source)}`
    : "no xtool";
  const sdk = tools.sdk.found ? `SDK ${tools.sdk.version}` : "no darwin SDK";
  const wsl =
    report.platform === "win32"
      ? tools.wsl.found
        ? `WSL: ${tools.wsl.distros.join(", ") || "no distribution"}`
        : "no WSL"
      : null;
  return (
    <SettingRow
      stacked
      label="This computer"
      help={
        <span>
          <span className={STATE_CLASS[report.iosBuild]}>{STATE_LABEL[report.iosBuild]}</span>
          <span className="text-muted-foreground"> · {report.platform}</span>
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        {xcode && <Chip>{xcode}</Chip>}
        <Chip>{swift}</Chip>
        <Chip>{xtool}</Chip>
        <Chip>{sdk}</Chip>
        {wsl && <Chip>{wsl}</Chip>}
        {tools.simulator.found && (
          <Chip>{tools.simulator.version ?? "Simulator orchestrator"}</Chip>
        )}
      </div>
      <StageList report={report} />
    </SettingRow>
  );
}

/**
 * Settings > iOS toolchain: this computer's Xcode/xcodebuild, Swift, xtool, darwin SDK, WSL,
 * Simulator orchestrators, signing identities and the 14-stage coverage report. Read-only
 * guidance - installing anything stays the user's job (docs/ios-toolchain.md).
 */
export function IosToolchainSettings() {
  const { data, isLoading, error } = useIosToolchain();
  const refresh = useRefreshIosToolchain();
  return (
    <SettingsSection
      title="iOS toolchain"
      description="Detected locally, with bounded probes. Nothing is installed, downloaded or launched."
      hint="CodeDen runs `xcodebuild -version`, `swift --version`, `xtool --version`, `swift sdk list`, version checks for SourceKit-LSP, lldb, x86Sim/Simbox, usbmuxd/usbipd, Xcode's resource tools and Instruments, and reads signing identities (macOS) or lists WSL distributions (Windows), checking inside WSL when a tool is missing natively. It never installs Xcode, Swift or xtool, downloads an SDK, signs in to Apple, or bundles x86Sim (GPL-3.0). The stage-by-stage matrix and its host columns are docs/ios-toolchain.md."
    >
      {isLoading ? (
        <div className="px-4 py-3.5 text-2xs text-muted-foreground" role="status">
          Checking the toolchain…
        </div>
      ) : error ? (
        <div className="px-4 py-3.5 text-2xs text-destructive">
          Detection failed: {error.message}
        </div>
      ) : data ? (
        <ReportRow report={data.report} />
      ) : null}
      <SettingRow
        label="Check again"
        help="Re-runs the probes instead of using the cache. Install a toolchain (or start WSL), then refresh."
      >
        <Button
          size="sm"
          variant="outline"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </SettingRow>
    </SettingsSection>
  );
}
