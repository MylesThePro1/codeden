import type { MinecraftToolchainReport } from "@codeden/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useMinecraftToolchain, useRefreshMinecraftToolchain } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

const STATE_LABEL: Record<MinecraftToolchainReport["minecraftBuild"], string> = {
  "gradle-jdk25": "Gradle + Java 25",
  "gradle-other-jdk": "Gradle, other JDK",
  unavailable: "Unavailable",
};

const STATE_CLASS: Record<MinecraftToolchainReport["minecraftBuild"], string> = {
  "gradle-jdk25": "text-status-done",
  "gradle-other-jdk": "text-status-waiting",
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
function ReportRow({ report }: { report: MinecraftToolchainReport }) {
  const java = report.java?.major ? `Java ${report.java.major}` : "no Java";
  const gradle = report.gradle.wrapper
    ? `Gradle wrapper${report.gradle.version ? ` ${report.gradle.version}` : ""}`
    : "no Gradle wrapper";
  const server = report.serverDir
    ? `${report.serverDir.markers.length} server marker${report.serverDir.markers.length === 1 ? "" : "s"}, ${report.serverDir.plugins.length} known plugin${report.serverDir.plugins.length === 1 ? "" : "s"}`
    : "no server dir";
  return (
    <SettingRow
      stacked
      label={report.projectName}
      help={
        <span>
          <span className={STATE_CLASS[report.minecraftBuild]}>
            {STATE_LABEL[report.minecraftBuild]}
          </span>
          {report.expectedJava ? ` · build declares Java ${report.expectedJava}` : ""}
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        <Chip>{java}</Chip>
        <Chip>{gradle}</Chip>
        <Chip>
          {report.pluginYml
            ? `api-version ${report.pluginYml.apiVersion ?? "legacy"}`
            : "no plugin.yml"}
        </Chip>
        <Chip>{server}</Chip>
        <Chip>{report.docker.installed ? "Docker" : "no Docker"}</Chip>
      </div>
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
 * Settings > Minecraft toolchain: what CodeDen detects of each project's JDK, Gradle wrapper,
 * plugin descriptor, server directory and Docker. Read-only guidance - installing a JDK or
 * Gradle stays the user's job (docs/minecraft-toolchain.md).
 */
export function MinecraftToolchainSettings() {
  const { data, isLoading, error } = useMinecraftToolchain();
  const refresh = useRefreshMinecraftToolchain();
  const reports = data?.reports ?? [];
  return (
    <SettingsSection
      title="Minecraft toolchain"
      description="Detected locally, with bounded probes. Nothing is installed or launched."
      hint="CodeDen runs `java -version`, reads the Gradle wrapper, plugin.yml, server markers and `docker --version` once per project folder, and caches the answer until you refresh. It never downloads a server jar, installs a JDK or starts a server. Paper 26.1+ needs Java 25; the full setup guide (Paper/Purpur/Velocity, plugin stack, config hierarchy, JVM flags, profiling, deploy, resource packs, security) is docs/minecraft-toolchain.md."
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
          Add a project to detect its Minecraft toolchain.
        </div>
      ) : (
        reports.map((report) => <ReportRow key={report.projectId} report={report} />)
      )}
      <SettingRow
        label="Check again"
        help="Re-runs the probes instead of using the cache. Install a JDK (adoptium.net or your package manager) or commit a Gradle wrapper, then refresh."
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
