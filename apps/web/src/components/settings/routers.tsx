import type { RouterView } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useClient } from "@/lib/api";
import { SettingRow, SettingsSection } from "./settings-ui";

export const routersKey = ["routers"] as const;

/** "12 models", "no models yet", and the last discovery error under it. */
function ModelSummary({ router }: { router: RouterView }) {
  const count = router.models.length;
  return (
    <div className="space-y-1">
      <div className="text-2xs text-muted-foreground">
        {count === 0 ? "No models listed yet." : `${count} models`}
        {router.modelsAt && count > 0
          ? ` · read ${router.modelsAt.slice(0, 16).replace("T", " ")}`
          : ""}
        {!router.hasApiKey ? " · no API key stored" : ""}
      </div>
      {count > 0 && (
        <ul className="flex flex-wrap gap-1">
          {router.models.slice(0, 8).map((m) => (
            <li
              key={m.id}
              title={m.label ?? m.id}
              className="rounded border border-border px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
            >
              {router.id}/{m.id}
            </li>
          ))}
          {count > 8 && (
            <li className="px-1 py-0.5 text-2xs text-muted-foreground">+{count - 8} more</li>
          )}
        </ul>
      )}
      {router.modelsError && (
        <p className="text-2xs text-destructive" role="status">
          {router.modelsError}
        </p>
      )}
    </div>
  );
}

/** One saved router: its name, endpoint and key, with Save, Test and Remove. */
function RouterRow({ router }: { router: RouterView }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [name, setName] = useState(router.name);
  const [baseUrl, setBaseUrl] = useState(router.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [confirming, setConfirming] = useState(false);
  const done = () => void queryClient.invalidateQueries({ queryKey: routersKey });

  const save = useMutation({
    mutationFn: () =>
      client.routers.update(router.id, {
        ...(name.trim() && name !== router.name ? { name } : {}),
        ...(baseUrl.trim() && baseUrl !== router.baseUrl ? { baseUrl } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: (saved) => {
      setApiKey("");
      done();
      if (saved.router.modelsError) {
        toast.warning(`${saved.router.name} saved, but not reachable`, {
          description: saved.router.modelsError,
        });
      } else {
        toast.success(`${saved.router.name} saved`, {
          description: `${saved.router.models.length} models listed.`,
        });
      }
    },
    onError: (e) => toast.error("Router not saved", { description: e.message }),
  });

  const test = useMutation({
    mutationFn: () => client.routers.test(router.id),
    onSuccess: (result) => {
      done();
      if (result.ok) {
        toast.success(`${router.name}: connected`, {
          description: `${result.models.length} models${result.latencyMs !== undefined ? ` in ${result.latencyMs} ms` : ""}.`,
        });
      } else {
        toast.error(`${router.name}: not connected`, { description: result.error });
      }
    },
    onError: (e) => toast.error(`${router.name}: test failed`, { description: e.message }),
  });

  const remove = useMutation({
    mutationFn: () => client.routers.remove(router.id),
    onSuccess: () => {
      done();
      toast.success(`${router.name} removed`);
    },
    onError: (e) => toast.error("Router not removed", { description: e.message }),
  });

  return (
    <SettingRow label={router.name} help={`Models appear as ${router.id}/<model>.`} stacked>
      <div className="space-y-2" data-testid={`router-${router.id}`}>
        <div className="flex flex-wrap gap-1.5">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={`${router.name} name`}
            className="h-7 w-44 text-xs"
          />
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            aria-label={`${router.name} base URL`}
            placeholder="https://router.example/v1"
            className="h-7 w-80 font-mono text-xs"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            aria-label={`${router.name} API key`}
            placeholder={router.hasApiKey ? "•••• stored in keychain" : "Paste API key"}
            className="h-7 w-80 font-mono text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            disabled={save.isPending}
            onClick={() => save.mutate()}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-xs"
            disabled={test.isPending}
            onClick={() => test.mutate()}
          >
            <RefreshCw className={test.isPending ? "size-3 animate-spin" : "size-3"} aria-hidden />
            Test connection
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${router.name}`}
            onClick={() => setConfirming(true)}
          >
            <Trash2 />
          </Button>
        </div>
        <ModelSummary router={router} />
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {router.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its models leave the picker and its API key is deleted from the keychain. The router
              itself is not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingRow>
  );
}

/** The form for a new router: name, base URL and key, then discovery on the server. */
function AddRouter() {
  const client = useClient();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const add = useMutation({
    mutationFn: () =>
      client.routers.create({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: (saved) => {
      setName("");
      setBaseUrl("");
      setApiKey("");
      void queryClient.invalidateQueries({ queryKey: routersKey });
      if (saved.router.modelsError) {
        toast.warning(`${saved.router.name} added, but not reachable`, {
          description: saved.router.modelsError,
        });
      } else {
        toast.success(`${saved.router.name} added`, {
          description: `${saved.router.models.length} models listed.`,
        });
      }
    },
    onError: (e) => toast.error("Router not added", { description: e.message }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && baseUrl.trim()) add.mutate();
  };
  return (
    <SettingRow
      label="Add a router"
      help="An OpenAI-compatible endpoint, such as FreeLLMAPI, 9Router or LiteLLM. Its models are read from /models and run through OpenCode."
      stacked
    >
      <form onSubmit={submit} className="flex flex-wrap items-center gap-1.5">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name"
          aria-label="New router name"
          className="h-7 w-44 text-xs"
        />
        <Input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://router.example/v1"
          aria-label="New router base URL"
          className="h-7 w-80 font-mono text-xs"
        />
        <Input
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="API key (optional)"
          aria-label="New router API key"
          className="h-7 w-44 font-mono text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          className="h-7 gap-1 text-xs"
          disabled={!name.trim() || !baseUrl.trim() || add.isPending}
        >
          <Plus className="size-3" aria-hidden />
          Add
        </Button>
      </form>
    </SettingRow>
  );
}

/**
 * Routers (Settings → Providers → Routers): OpenAI-compatible endpoints added as OpenCode
 * custom providers. Keys go to the OS keychain; models are discovered and cached.
 */
export function RouterSettings() {
  const client = useClient();
  const routers = useQuery({ queryKey: routersKey, queryFn: () => client.routers.list() });
  return (
    <SettingsSection
      title="Routers"
      description="OpenAI-compatible provider/model routers. Each one's models join the model picker as <router>/<model>, run through OpenCode, and their API keys stay in the OS keychain."
      hint="A router is a gateway in front of many providers or models (FreeLLMAPI, 9Router, LiteLLM, a local gateway). CodeDen reads the router's /models list and configures it for OpenCode, the agent that speaks OpenAI-compatible APIs. A model under an unreachable router shows as unavailable with the router's error, like any disconnected sub-provider."
    >
      {(routers.data?.routers ?? []).map((router) => (
        <RouterRow key={`${router.id}:${router.baseUrl}:${router.modelsAt}`} router={router} />
      ))}
      {routers.isPending && <Skeleton className="m-4 h-8" />}
      {routers.data && routers.data.routers.length === 0 && (
        <SettingRow label="No routers yet" help="Add one below.">
          <span />
        </SettingRow>
      )}
      {routers.error && (
        <SettingRow label="Routers could not be loaded" help={routers.error.message}>
          <span />
        </SettingRow>
      )}
      <AddRouter />
    </SettingsSection>
  );
}
