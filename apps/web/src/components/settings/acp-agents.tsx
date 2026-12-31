import { type AcpAgentSetting, type AcpRegistryEntry, acpSecretKey } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { Library, Loader2, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useClient } from "@/lib/api";
import { useSnapshotData } from "@/lib/queries";
import { AcpRegistryBrowser } from "./acp-registry";
import { SecretField } from "./secret-field";
import { useSettings } from "./settings-ui";

const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
const ENV = /^[A-Z][A-Z0-9_]{0,63}$/;

const argsOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const envKeysOf = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((key) => key.trim())
    .filter(Boolean);

/** What the ACP agent form checks before saving (the server validates again). */
function validate(agent: AcpAgentSetting, others: AcpAgentSetting[]): string | null {
  if (!SLUG.test(agent.id)) return "The id is a lowercase slug: letters, digits and dashes.";
  if (agent.id === "auto") return '"auto" is reserved for automatic provider choice.';
  if (others.some((a) => a.id === agent.id))
    return `Another ACP agent already uses the id "${agent.id}".`;
  if (!agent.label.trim()) return "Give the agent a name.";
  if (!agent.command.trim()) return "The command is required.";
  if (agent.envKeys.some((key) => !ENV.test(key)))
    return "Env var names look like GEMINI_API_KEY: capitals, digits and underscores.";
  return null;
}

/**
 * Settings → Providers, for one registered ACP agent: test its connection, edit or remove it.
 * Built-in providers never get these (only agents in `providers.acpAgents` do).
 */
export function AcpAgentActions({ agent }: { agent: AcpAgentSetting }) {
  const client = useClient();
  const { settings } = useSettings();
  const [editing, setEditing] = useState(false);
  const test = useMutation({
    mutationFn: () => client.refreshModels(agent.id),
    onSuccess: (result) => {
      const provider = result.providers.find((p) => p.id === agent.id);
      toast.success(`${agent.label} answered`, {
        description: provider
          ? `${provider.models.length} models · ${Object.values(provider.capabilities).filter(Boolean).length} capabilities`
          : undefined,
      });
    },
    onError: (error) =>
      toast.error(`${agent.label} did not answer`, { description: error.message }),
  });
  const remove = useMutation({
    mutationFn: async () => {
      // Its keychain entries first: once the agent is gone from settings the server refuses them.
      for (const env of agent.envKeys) {
        await client.secrets.remove(acpSecretKey(agent.id, env)).catch(() => undefined);
      }
      await client.updateSettings({
        providers: {
          acpAgents: settings.providers.acpAgents.filter((a) => a.id !== agent.id),
          disabled: settings.providers.disabled.filter((id) => id !== agent.id),
        },
      });
    },
    onSuccess: () => toast.success(`${agent.label} removed`),
    onError: (error) => toast.error("Agent not removed", { description: error.message }),
  });
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={test.isPending}
        onClick={() => test.mutate()}
        aria-label={`Test ${agent.label}`}
      >
        {test.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Test
      </Button>
      <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
        <Pencil /> Edit
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={remove.isPending}
        onClick={() => remove.mutate()}
        aria-label={`Remove ${agent.label}`}
      >
        <Trash2 />
      </Button>
      {editing && <AcpAgentDialog agent={agent} onClose={() => setEditing(false)} />}
    </>
  );
}

/** "Add ACP agent": one button and its dialog, for the providers section. */
export function AddAcpAgent() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <p className="text-xs text-muted-foreground">
          Registered ACP agents appear above with the built-in providers.
        </p>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Plus /> Add ACP agent
        </Button>
      </div>
      {open && <AcpAgentDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The add/edit form: id, name, command, args and env var names.
 * Secrets are separate fields, shown once the agent is saved (the keychain entry is named
 * after the agent).
 */
export function AcpAgentDialog({
  agent,
  onClose,
}: {
  agent?: AcpAgentSetting;
  onClose: () => void;
}) {
  const client = useClient();
  const { settings } = useSettings();
  const [id, setId] = useState(agent?.id ?? "");
  const [label, setLabel] = useState(agent?.label ?? "");
  const [command, setCommand] = useState(agent?.command ?? "");
  const [args, setArgs] = useState(agent?.args.join("\n") ?? "");
  const [envText, setEnvText] = useState(agent?.envKeys.join(", ") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"form" | "browse">("form");
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const taken = new Set([
    ...providers.map((p) => p.id),
    ...settings.providers.acpAgents.map((a) => a.id),
  ]);
  const others = settings.providers.acpAgents.filter((a) => a.id !== agent?.id);
  const pickFromRegistry = (entry: AcpRegistryEntry) => {
    setId(entry.id);
    setLabel(entry.name);
    setCommand(entry.command);
    setArgs(entry.args.join("\n"));
    setError(null);
    setView("form");
  };
  const next: AcpAgentSetting = {
    id: id.trim(),
    label: label.trim(),
    command: command.trim(),
    args: argsOf(args),
    envKeys: envKeysOf(envText),
  };
  const save = useMutation({
    mutationFn: async (test: boolean) => {
      const problem = validate(next, others);
      if (problem) throw new Error(problem);
      // Keys the agent no longer uses go with the change (after that the server refuses them).
      if (agent) {
        for (const env of agent.envKeys.filter((key) => !next.envKeys.includes(key))) {
          await client.secrets.remove(acpSecretKey(agent.id, env)).catch(() => undefined);
        }
      }
      // Keep the agent where it was in the list.
      const list = agent
        ? settings.providers.acpAgents.map((a) => (a.id === agent.id ? next : a))
        : [...settings.providers.acpAgents, next];
      await client.updateSettings({ providers: { acpAgents: list } });
      if (test) return client.refreshModels(next.id);
    },
    onSuccess: (result) => {
      if (result) {
        const provider = result.providers.find((p) => p.id === next.id);
        toast.success(`${next.label} answered`, {
          description: provider
            ? `${provider.models.length} models · ${Object.values(provider.capabilities).filter(Boolean).length} capabilities`
            : undefined,
        });
      } else {
        toast.success(`${next.label} saved`);
      }
      onClose();
    },
    onError: (e) => setError(e.message),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg" showCloseButton={!save.isPending}>
        <DialogHeader>
          <DialogTitle>
            {agent
              ? `Edit ${agent.label}`
              : view === "browse"
                ? "Browse the ACP Registry"
                : "Add an ACP agent"}
          </DialogTitle>
          <DialogDescription>
            {view === "browse"
              ? "Pick an agent to fill in the form; nothing is downloaded or run."
              : "Any agent CLI that speaks the Agent Client Protocol on stdio. CodeDen starts `command` with these arguments and drives it like the built-in providers."}
          </DialogDescription>
        </DialogHeader>
        {view === "browse" ? (
          <AcpRegistryBrowser
            taken={taken}
            onPick={pickFromRegistry}
            onBack={() => setView("form")}
          />
        ) : (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
              <Label htmlFor="acp-id">Id</Label>
              <Input
                id="acp-id"
                value={id}
                disabled={!!agent}
                onChange={(e) => setId(e.target.value)}
                placeholder="gemini"
                className="h-8 font-mono text-xs"
              />
              <Label htmlFor="acp-label">Name</Label>
              <Input
                id="acp-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Gemini CLI"
                className="h-8"
              />
              <Label htmlFor="acp-command">Command</Label>
              <Input
                id="acp-command"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="gemini"
                className="h-8 font-mono text-xs"
              />
              <Label htmlFor="acp-args">Arguments</Label>
              <Textarea
                id="acp-args"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
                placeholder={"--acp\n--some-flag"}
                rows={2}
                className="font-mono text-xs"
              />
              <Label htmlFor="acp-env">Env vars</Label>
              <Textarea
                id="acp-env"
                value={envText}
                onChange={(e) => setEnvText(e.target.value)}
                placeholder="GEMINI_API_KEY, GEMINI_HOME"
                rows={2}
                className="font-mono text-xs"
              />
            </div>
            <p className="text-2xs text-muted-foreground">
              One argument per line. Env vars are names only; their values go to the OS keychain
              after saving.
            </p>
            {agent && agent.envKeys.length > 0 && (
              <div className="space-y-2 rounded-md border bg-muted/30 p-2">
                <p className="text-2xs font-medium text-muted-foreground">
                  Keychain values for the saved agent
                </p>
                {agent.envKeys.map((env) => (
                  <div key={env} className="space-y-1">
                    <span className="block truncate font-mono text-2xs">{env}</span>
                    <SecretField secret={acpSecretKey(agent.id, env)} label={env} />
                  </div>
                ))}
              </div>
            )}
            {error && (
              <p role="alert" className="text-xs text-status-failed">
                {error}
              </p>
            )}
          </div>
        )}
        {view === "form" && (
          <DialogFooter>
            {!agent && (
              <Button variant="outline" disabled={save.isPending} onClick={() => setView("browse")}>
                <Library /> Browse registry
              </Button>
            )}
            <Button variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(true)}>
              {save.isPending ? <Loader2 className="animate-spin" /> : null} Save &amp; test
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(false)}>
              Save
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
