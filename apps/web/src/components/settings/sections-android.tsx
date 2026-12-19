import type { AndroidToolchainReport } from "@codeden/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useAndroidToolchain, useRefreshAndroidToolchain } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

const STATE_LABEL: Record<AndroidToolchainReport["androidBuild"], string> = {
  "android-cli": "Android CLI",
  "gradle-wrapper": "Gradle wrapper",
  unavailable: "Unavailable",
};

const STATE_CLASS: Record<AndroidToolchainReport["androidBuild"], string> = {
  "android-cli": "text-status-done",
  "gradle-wrapper": "text-status-done",
  unavailable: "text-muted-foreground",
};

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground">
      {children}
    </span>
  );
}

/** One project's report: the verdict, what each probe saw, and every named reason. */
function ReportRow({ report }: { report: AndroidToolchainReport }) {
  const java = report.java?.major ? `Java ${report.java.major}` : "no Java";
  const cli = report.androidCli.installed
    ? `Android CLI${report.androidCli.version ? ` ${report.androidCli.version}` : ""}`
    : report.sdkManager.installed
      ? `sdkmanager ${report.sdkManager.version ?? ""}`.trim()
      : "no Android CLI";
  const sdk = report.sdk.root
    ? `${report.sdk.platforms.length} platform${report.sdk.platforms.length === 1 ? "" : "s"}, ${report.sdk.buildTools.length} build-tools`
    : "no SDK root";
  const adb = report.adb.installed
    ? `adb${report.adb.version ? ` ${report.adb.version}` : ""}${report.adb.devices.length ? ` (${report.adb.devices.length} device${report.adb.devices.length === 1 ? "" : "s"})` : ""}`
    : "no adb";
  const emulator = report.emulator.installed
    ? `emulator ${report.emulator.accel}${report.emulator.usable ? "" : " (not usable)"}`
    : "no emulator";
  const gradle = report.gradle.wrapper
    ? `Gradle wrapper${report.gradle.version ? ` ${report.gradle.version}` : ""}`
    : "no Gradle wrapper";
  return (
    <SettingRow
      stacked
      label={report.projectName}
      help={
        <span>
          <span className={STATE_CLASS[report.androidBuild]}>
            {STATE_LABEL[report.androidBuild]}
          </span>
          {report.gradle.targetSdk ? ` · targetSdk ${report.gradle.targetSdk}` : ""}
          {report.gradle.flavors.length ? ` · flavors ${report.gradle.flavors.join(", ")}` : ""}
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        <Chip>{java}</Chip>
        <Chip>{cli}</Chip>
        <Chip>{sdk}</Chip>
        <Chip>{adb}</Chip>
        <Chip>{emulator}</Chip>
        <Chip>{gradle}</Chip>
        {report.project.manifest ? <Chip>manifest</Chip> : null}
        {report.signing.configured ? <Chip>signing via {report.signing.via}</Chip> : null}
        {report.security.jadx || report.security.apktool || report.security.androguard ? (
          <Chip>
            {["jadx", "apktool", "androguard"]
              .filter((name) => report.security[name as keyof typeof report.security])
              .join(", ")}
          </Chip>
        ) : null}
        {report.project.compose ? <Chip>Compose</Chip> : null}
        {report.project.wear ? <Chip>Wear</Chip> : null}
        {report.project.auto ? <Chip>Auto</Chip> : null}
        {report.project.tv ? <Chip>TV</Chip> : null}
      </div>
      {report.suggestedChecks.length > 0 && (
        <ul className="mt-2 space-y-1 text-2xs text-muted-foreground">
          {report.suggestedChecks.map((check) => (
            <li key={check} className="font-mono text-[10px] text-foreground/70">
              {check}
            </li>
          ))}
        </ul>
      )}
      {report.reasons.length > 0 && (
        <ul className="mt-2 space-y-1 text-2xs text-muted-foreground">
          {report.reasons.map((reason) => (
            <li key={`${reason.code}:${reason.detail}`}>
              <span className="font-mono text-[10px] text-foreground/70">{reason.code}</span>{" "}
              {reason.detail}
            </li>
          ))}
        </ul>
      )}
    </SettingRow>
  );
}

/**
 * Settings > Android toolchain: what CodeDen detects of each project's JDK, Android CLI,
 * SDK tree, adb, emulator acceleration and Gradle wrapper. Read-only guidance - installing
 * a JDK or the SDK stays the user's job (docs/android-toolchain.md).
 */
export function AndroidToolchainSettings() {
  const { data, isLoading, error } = useAndroidToolchain();
  const refresh = useRefreshAndroidToolchain();
  const reports = data?.reports ?? [];
  return (
    <SettingsSection
      title="Android toolchain"
      description="Detected locally, with bounded probes. Nothing is installed or launched."
      hint="CodeDen runs `java -version`, `android -V` (or sdkmanager/avdmanager), `adb version`, one bounded `adb devices` and `emulator -accel-check`, then reads the Gradle wrapper and Android project files. It never downloads an SDK, installs a JDK, starts an emulator or touches a keystore. AGP 9.x needs JDK 17+. Full setup, build, test, signing, R8, security and store guidance is docs/android-toolchain.md."
    >
      {isLoading ? (
        <div className="px-4 py-3.5 text-2xs text-muted-foreground" role="status">
          Checking the toolchain…
        </div>
      ) : error ? (
        <div className="px-4 py-3.5 text-2xs text-destructive">
          Detection failed: {error.message}
        </div>
      ) : reports.length === 0 ? (
        <div className="px-4 py-3.5 text-2xs text-muted-foreground">
          Add a project to detect its Android toolchain.
        </div>
      ) : (
        reports.map((report) => <ReportRow key={report.projectId} report={report} />)
      )}
      <SettingRow
        label="Check again"
        help="Re-runs the probes instead of using the cache. Install the Android CLI or SDK, a JDK 17+, or commit a Gradle wrapper, then refresh."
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
