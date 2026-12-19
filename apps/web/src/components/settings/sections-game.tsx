import type { GameEngineDetection, GameEngineId, GameToolchainReport } from "@codeden/contracts";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useGameToolchain, useRefreshGameToolchain } from "@/lib/queries";
import { SettingRow, SettingsSection } from "./settings-ui";

const ENGINE_LABEL: Record<GameEngineId, string> = {
  godot: "Godot",
  unity: "Unity",
  unreal: "Unreal Engine",
  gamemaker: "GameMaker",
  defold: "Defold",
  cocos: "Cocos Creator",
  roblox: "Roblox",
  custom: "Custom engine",
};

const BUILD_LABEL: Record<GameEngineDetection["build"], string> = {
  "godot-headless": "headless builds",
  "unity-batchmode": "batchmode (licence)",
  "unreal-uat": "BuildCookRun",
  unavailable: "unavailable",
};

const BUILD_CLASS: Record<GameEngineDetection["build"], string> = {
  "godot-headless": "text-status-done",
  "unity-batchmode": "text-status-waiting",
  "unreal-uat": "text-status-done",
  unavailable: "text-muted-foreground",
};

function Chip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-2xs text-muted-foreground"
    >
      {children}
    </span>
  );
}

/** One project's report: each engine's capability and reasons, then the other tools. */
function ReportRow({ report }: { report: GameToolchainReport }) {
  const blender = report.dcc.blender;
  const reaper = report.dcc.reaper;
  const shaders = report.shaderCompilers.map((t) => t.label);
  const profilers = report.profilers.map((t) => t.label);
  return (
    <SettingRow
      stacked
      label={report.projectName}
      help={
        <span>
          {report.engines.length > 0
            ? `${report.engines.length} engine${report.engines.length === 1 ? "" : "s"} detected`
            : "No game engine detected"}
          {report.cached ? " · cached" : ""}
        </span>
      }
      hint={
        <span>
          Bounded, read-only probes on the runner's machine: project markers, PATH tools, short
          version commands. Nothing is installed, downloaded or licensed. Full guidance:
          docs/game-toolchain.md.
        </span>
      }
    >
      <div className="space-y-2">
        {report.engines.map((engine) => (
          <div key={engine.engine} className="rounded-lg border border-border px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-2xs font-medium">{ENGINE_LABEL[engine.engine]}</span>
              <span className={`text-2xs ${BUILD_CLASS[engine.build]}`}>
                {BUILD_LABEL[engine.build]}
              </span>
              {engine.tool && (
                <span className="truncate font-mono text-[10px] text-muted-foreground">
                  {engine.tool.path}
                  {engine.tool.version ? ` · ${engine.tool.version}` : " · version unverified"}
                </span>
              )}
            </div>
            <ul className="mt-1 space-y-0.5 text-2xs text-muted-foreground">
              {engine.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            {engine.commands.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-2xs">
                {engine.commands.map((command) => (
                  <li key={command.command} className="font-mono text-[10px] text-foreground/70">
                    {command.command}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        <div className="flex flex-wrap gap-1.5">
          <Chip title={blender?.path}>
            Blender {blender ? (blender.version ?? "present") : "not found"}
          </Chip>
          <Chip title={reaper?.path}>REAPER {reaper ? "present" : "not found"}</Chip>
          <Chip
            title={
              report.gitLfs.attributes
                ? ".gitattributes uses LFS filters"
                : ".gitattributes has no filter=lfs entries"
            }
          >
            Git LFS {report.gitLfs.found ? (report.gitLfs.version ?? "present") : "not found"}
            {report.gitLfs.found && !report.gitLfs.attributes ? " · untracked binaries" : ""}
          </Chip>
          {shaders.length > 0 && <Chip>shaders: {shaders.join(", ")}</Chip>}
          {profilers.length > 0 && <Chip>profilers: {profilers.join(", ")}</Chip>}
        </div>
        {report.platforms.map((platform) => (
          <div key={platform.id} className="rounded-lg border border-border px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-2xs font-medium">{platform.label}</span>
              {platform.tools.map((t) => (
                <Chip key={t.id} title={t.path}>
                  {t.label}
                </Chip>
              ))}
            </div>
            <ul className="mt-1 space-y-0.5 text-2xs text-muted-foreground">
              {platform.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            {platform.commands.length > 0 && (
              <ul className="mt-1 space-y-0.5 font-mono text-[10px] text-foreground/70">
                {platform.commands.map((command) => (
                  <li key={command.command}>{command.command}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {report.middleware.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {report.middleware.map((entry) => (
              <Chip key={entry.id} title={entry.note}>
                {entry.label} · {entry.kind}
              </Chip>
            ))}
          </div>
        )}
        {report.notes.length > 0 && (
          <ul className="space-y-0.5 text-2xs text-muted-foreground">
            {report.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </div>
    </SettingRow>
  );
}

/**
 * Settings > Game toolchain: what CodeDen detects of each project's engines and build tools,
 * DCC tools, git-lfs, middleware config and shader/profiler tools. Detection only: CodeDen
 * never installs an engine or DCC tool and never manages a licence (docs/game-toolchain.md).
 */
export function GameToolchainSettings() {
  const { data, isLoading, error } = useGameToolchain();
  const refresh = useRefreshGameToolchain();
  const reports = data?.reports ?? [];
  return (
    <SettingsSection
      title="Game toolchain"
      description="Detected engines, content tools and middleware on this machine. Nothing is installed, downloaded or licensed."
      hint="CodeDen reads engine project markers and checks PATH for editor/build tools, then runs short version commands for what it finds. Unity and Unreal are never launched: their licences are yours to activate. Blender is run only as an external process for headless scripts. Full pipeline guidance (engines, rendering, DCC, middleware, anti-cheat, audio, accessibility, ratings, CI, distribution) is docs/game-toolchain.md."
    >
      {isLoading ? (
        <div className="px-4 py-3.5 text-2xs text-muted-foreground" role="status">
          Checking the game toolchain…
        </div>
      ) : error ? (
        <div className="px-4 py-3.5 text-2xs text-destructive">
          Detection failed: {error.message}
        </div>
      ) : reports.length === 0 ? (
        <div className="px-4 py-3.5 text-2xs text-muted-foreground">
          Add a project to detect its game toolchain.
        </div>
      ) : (
        reports.map((report) => <ReportRow key={report.projectId} report={report} />)
      )}
      <SettingRow
        label="Check again"
        help="Re-runs the probes instead of using the cache. Install an engine, DCC tool or shader compiler yourself, then refresh."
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
