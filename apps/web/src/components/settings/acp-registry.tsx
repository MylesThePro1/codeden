import type { AcpRegistryEntry } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2, Search } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";

/**
 * "Browse registry" inside the Add ACP agent dialog: lists the official ACP Registry through
 * the server, with a search field, loading/error/empty states and entries already added
 * marked. Picking one only pre-fills the form; nothing is downloaded or run.
 */
export function AcpRegistryBrowser({
  taken,
  onPick,
  onBack,
}: {
  /** Provider ids already available (built-in or saved ACP agents). */
  taken: ReadonlySet<string>;
  onPick: (entry: AcpRegistryEntry) => void;
  onBack: () => void;
}) {
  const client = useClient();
  const [search, setSearch] = useState("");
  const registry = useQuery({
    queryKey: ["acp-registry"],
    queryFn: () => client.getAcpRegistry(),
    staleTime: 5 * 60_000,
  });
  const query = search.trim().toLowerCase();
  const entries = (registry.data?.agents ?? []).filter(
    (entry) =>
      !query ||
      entry.id.toLowerCase().includes(query) ||
      entry.name.toLowerCase().includes(query) ||
      entry.description.toLowerCase().includes(query),
  );
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft /> Back
        </Button>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search registry agents"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search agents"
            className="h-8 pl-7"
          />
        </div>
      </div>
      {registry.isPending ? (
        <p className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
          <Loader2 className="animate-spin" /> Loading the ACP Registry…
        </p>
      ) : registry.isError ? (
        <div role="alert" className="space-y-2 py-4 text-xs text-status-failed">
          <p>Couldn't load the ACP Registry: {registry.error.message}</p>
          <Button size="sm" variant="outline" onClick={() => registry.refetch()}>
            Try again
          </Button>
        </div>
      ) : (registry.data?.agents.length ?? 0) === 0 ? (
        <p className="py-6 text-xs text-muted-foreground">
          The ACP Registry has no agents for this platform.
        </p>
      ) : entries.length === 0 ? (
        <p className="py-6 text-xs text-muted-foreground">No agents match “{search.trim()}”.</p>
      ) : (
        <ul className="max-h-80 space-y-1 overflow-y-auto pr-1">
          {entries.map((entry) => {
            const added = taken.has(entry.id);
            return (
              <li
                key={entry.id}
                data-testid={`acp-registry-${entry.id}`}
                className="flex items-start justify-between gap-3 rounded-md border px-3 py-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-[13px] font-medium">
                    {entry.name}{" "}
                    <span className="font-normal text-muted-foreground">v{entry.version}</span>
                  </p>
                  {entry.description && (
                    <p className="line-clamp-2 text-2xs text-muted-foreground">
                      {entry.description}
                    </p>
                  )}
                  <p className="truncate font-mono text-2xs text-muted-foreground">
                    {[entry.command, ...entry.args].join(" ")}
                  </p>
                  {entry.license && (
                    <p className="text-2xs text-muted-foreground">License: {entry.license}</p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant={added ? "ghost" : "outline"}
                  disabled={added}
                  onClick={() => onPick(entry)}
                >
                  {added ? "Already added" : "Pick"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-2xs text-muted-foreground">
        Picking an agent only fills in the form. CodeDen does not download or run it; install its
        CLI yourself and save the form.
      </p>
    </div>
  );
}
