import type { LinuxProbe, LinuxToolchainReport } from "@codeden/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useLinuxToolchain, useRefreshLinuxToolchain } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

const STATE_LABEL: Record<LinuxToolchainReport["linuxPipeline"], string> = {
  ready: "Ready",
  partial: "Partial",
  unavailable: "Unavailable",
};

const STATE_CLASS: Record<LinuxToolchainReport["linuxPipeline"], string> = {
  ready: "text-status-done",
  partial: "text-status-waiting",
  unavailable: "text-muted-foreground",
};

const PROBE_CLASS: Record<LinuxProbe["state"], string> = {
  ok: "text-status-done",
  "wrong-version": "text-status-waiting",
  "not-running": "text-status-waiting",
  missing: "text-muted-foreground",
  skipped: "text-muted-foreground",
};

function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-2xs ${className ?? "text-muted-foreground"}`}
    >
      {children}
    </span>
  );
}

/** One project's report: the verdict, the host distro, the tools that need attention and every reason. */
function ReportRow({ report }: { report: LinuxToolchainReport }) {
  const attention = report.probes.filter((probe) => probe.state !== "ok");
  const ok = report.probes.length - attention.length;
  const distro = report.distro.name
    ? `${report.distro.name}${report.distro.version ? ` (${report.distro.version})` : ""}`
    : report.distro.family;
  return (
    <SettingRow
      stacked
      label={report.projectName}
      help={
        <span>
          <span className={STATE_CLASS[report.linuxPipeline]}>
            {STATE_LABEL[report.linuxPipeline]}
          </span>
          {` · ${distro}`}
          {report.kernel ? ` · kernel ${report.kernel}` : ""}
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        <Chip>{report.packageManager.command ?? "no package manager"}</Chip>
        {report.projectMarkers.map((marker) => (
          <Chip key={marker}>{marker}</Chip>
        ))}
        {ok > 0 && <Chip className="text-status-done">{ok} tools ok</Chip>}
        {attention.map((probe) => (
          <Chip key={probe.id} className={PROBE_CLASS[probe.state]}>
            {probe.id}: {probe.state}
          </Chip>
        ))}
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
 * Settings > Linux toolchain: what CodeDen detects of the host distro and each project's Linux
 * pipeline (build, test, packaging, containers, cross-compile, GUI, runtime, session, TUI and
 * sandboxing tools). Read-only guidance - nothing is installed (docs/linux-toolchain.md).
 */
export function LinuxToolchainSettings() {
  const { data, isLoading, error } = useLinuxToolchain();
  const refresh = useRefreshLinuxToolchain();
  const reports = data?.reports ?? [];
  return (
    <SettingsSection
      title="Linux toolchain"
      description="Detected locally, with bounded probes. Nothing is installed, downloaded or started."
      hint="CodeDen reads /etc/os-release, asks each tool for its version once per project folder and caches the answer until you refresh. It never runs an installer, adds a repository or starts a service. The full guide (distro matrix, packaging, verify gates, GUI toolkits, eBPF, io_uring, Landlock, TUI, Wayland/X11) is docs/linux-toolchain.md."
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
          Add a project to detect its Linux toolchain.
        </div>
      ) : (
        reports.map((report) => <ReportRow key={report.projectId} report={report} />)
      )}
      <SettingRow
        label="Check again"
        help="Re-runs the probes instead of using the cache. Install a missing tool with your distro's package manager, then refresh."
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
