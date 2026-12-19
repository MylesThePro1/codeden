import type { DevServerConfig } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ProjectConfigProblems } from "@/components/composer/project-config-problems";
import { SettingRow, SettingsSection } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";

const queryKey = (projectId: string) => ["project-dev-server", projectId] as const;

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Project page > Settings: the dev server and setup commands in `.codeden/project.json` (§9).
 * Sessions freeze them when they start, so a save applies to new sessions; the app test, the
 * factory app preview and the browser's dev-server list all read them. The save button follows
 * the form: it is disabled until the form differs from what is stored (#37).
 */
export function ProjectDevServer({ projectId }: { projectId: string }) {
  const client = useClient();
  const cache = useQueryClient();
  const settings = useQuery({
    queryKey: queryKey(projectId),
    queryFn: () => client.getProjectDevServer(projectId),
  });
  const [command, setCommand] = useState("");
  const [port, setPort] = useState("");
  const [cwd, setCwd] = useState("");
  const [setup, setSetup] = useState("");
  const data = settings.data;
  // The hash of the file the form was filled from: a plain refetch with the same file keeps
  // unsaved edits; a save (or someone else's edit) brings a new hash and resets the form.
  const applied = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!data || applied.current === data.sha256) return;
    applied.current = data.sha256;
    setCommand(data.devServer?.command ?? "");
    setPort(data.devServer?.port ? String(data.devServer.port) : "");
    setCwd(data.devServer?.cwd ?? "");
    setSetup(data.setup.join("\n"));
  }, [data]);

  const commandText = command.trim();
  const portNumber = port.trim() ? Number(port) : undefined;
  const portInvalid =
    portNumber !== undefined &&
    (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535);
  const next: { devServer: DevServerConfig | null; setup: string[] } = {
    devServer: commandText
      ? {
          command: commandText,
          ...(portNumber !== undefined && !portInvalid ? { port: portNumber } : {}),
          ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        }
      : null,
    setup: lines(setup),
  };
  const stored = {
    command: data?.devServer?.command ?? "",
    port: data?.devServer?.port,
    cwd: data?.devServer?.cwd ?? "",
    setup: data?.setup ?? [],
  };
  const changed =
    commandText !== stored.command ||
    (commandText !== "" && (portNumber !== stored.port || cwd.trim() !== stored.cwd));
  const dirty = data !== undefined && (changed || !same(next.setup, stored.setup));
  const save = useMutation({
    mutationFn: () =>
      client.saveProjectDevServer(projectId, {
        ...next,
        expectedSha256: data?.sha256 ?? null,
      }),
    onSuccess: (saved) => {
      cache.setQueryData(queryKey(projectId), saved);
      toast.success("Dev server settings saved");
    },
  });
  const fill = () => {
    if (!data) return;
    if (data.suggestion.command) setCommand(data.suggestion.command);
    if (data.suggestion.setup.length > 0) setSetup(data.suggestion.setup.join("\n"));
  };
  const offered =
    data !== undefined && (data.suggestion.command !== null || data.suggestion.setup.length > 0);

  return (
    <SettingsSection
      title="Dev server"
      description="How this project's app starts. App tests and the factory app preview use it, and running servers show in the browser's dev-server list. New sessions keep the settings they started with."
    >
      <SettingRow label="Command" help="For example pnpm dev." stacked>
        <Input
          aria-label="Dev server command"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder="pnpm dev"
          className="font-mono text-xs"
        />
      </SettingRow>
      <SettingRow label="Port" help="Optional. Used for discovery when the server prints no URL.">
        <Input
          aria-label="Dev server port"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value)}
          placeholder="5173"
          aria-invalid={portInvalid}
          className="w-28 font-mono text-xs"
        />
      </SettingRow>
      <SettingRow label="Working directory" help="Relative to the project root. Empty: the root.">
        <Input
          aria-label="Dev server working directory"
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          placeholder="."
          className="w-40 font-mono text-xs"
        />
      </SettingRow>
      <SettingRow
        label="Setup commands"
        help="One per line, run before the dev server in a fresh checkout, for example pnpm install."
        stacked
      >
        <Textarea
          aria-label="Setup commands"
          value={setup}
          onChange={(e) => setSetup(e.target.value)}
          rows={3}
          placeholder="pnpm install"
          className="font-mono text-xs"
        />
      </SettingRow>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <Button
          type="button"
          size="sm"
          disabled={!dirty || portInvalid || save.isPending || data?.valid === false}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        {offered && (
          <Button type="button" size="sm" variant="outline" onClick={fill}>
            <Sparkles /> Use detected
          </Button>
        )}
        {data && (
          <span className="text-2xs text-muted-foreground">
            {data.valid
              ? dirty
                ? "Unsaved changes"
                : "Saved"
              : "Fix .codeden/project.json before saving"}
          </span>
        )}
      </div>
      {data && data.problems.length > 0 && (
        <div className="px-4 pb-3">
          <ProjectConfigProblems problems={data.problems} />
        </div>
      )}
      {(save.error ?? settings.error) && (
        <p role="alert" className="px-4 pb-3 text-2xs text-destructive">
          {(save.error ?? settings.error)?.message}
        </p>
      )}
    </SettingsSection>
  );
}
