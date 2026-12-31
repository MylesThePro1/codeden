import type { Session, SlashCommand } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useClient } from "@/lib/api";
import {
  formatItemReference,
  rankItemCandidates,
  type WorkItemCandidate,
} from "@/lib/item-reference";
import { useSnapshotData } from "@/lib/queries";
import { canSearchTranscripts } from "@/lib/search";
import { rankThreadCandidates, threadAttachBlockFor, threadSourceLink } from "@/lib/thread-attach";
import { INIT_PROMPT } from "./init-prompt";
import type { Suggestion } from "./suggestion-menu";
import { detectTrigger, rankCommands, type Trigger } from "./trigger";

/**
 * Where `@`, `@thread`, `#` and `/` suggestions come from: a session (its worktree, its
 * provider's commands, other threads to attach, its project's issues and PRs), or a project and
 * the provider a New session draft would start with (none when no provider is ready: no `/`
 * entries).
 */
export type SuggestionSource =
  | { kind: "session"; sessionId: string }
  | { kind: "project"; projectId: string; provider: string | null };

const THREAD_SUGGESTION_LIMIT = 8;

const INIT_COMMAND: SlashCommand = {
  name: "init",
  description: "Draft or update AGENTS.md for this project",
  kind: "command",
};

const LOOP_COMMAND: SlashCommand = {
  name: "loop",
  description: "Repeat a prompt here: /loop 10m <prompt>, /loop stop",
  kind: "command",
};

/** Suggestions for the active `@`, `@thread` or `/` trigger at the caret. */
export function useSuggestions(source: SuggestionSource, text: string, caret: number) {
  const client = useClient();
  const trigger: Trigger | null = useMemo(() => detectTrigger(text, caret), [text, caret]);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const sourceKey =
    source.kind === "session" ? [source.sessionId] : ["project", source.projectId, source.provider];
  const snapshotSessions = useSnapshotData((s) => s.sessions, []);
  const projects = useSnapshotData((s) => s.projects, []);

  const mentions = useQuery({
    queryKey: ["mentions", ...sourceKey, trigger?.kind === "mention" ? trigger.query : null],
    queryFn: () => {
      const query = trigger?.query ?? "";
      return source.kind === "session"
        ? client.searchMentions(source.sessionId, query)
        : client.searchProjectMentions(source.projectId, query);
    },
    enabled: trigger?.kind === "mention",
    staleTime: 30_000,
  });
  const projectId =
    source.kind === "project"
      ? source.projectId
      : (snapshotSessions.find((s) => s.id === source.sessionId)?.projectId ?? null);
  const projectItems = useQuery({
    queryKey: ["item-suggestions", projectId],
    queryFn: async () => {
      if (!projectId) return [];
      const [issues, prs] = await Promise.all([
        client.github.issues(projectId, "all"),
        client.github.prs(projectId, "all"),
      ]);
      const items: WorkItemCandidate[] = [
        ...issues.issues.map((i) => ({
          kind: "issue" as const,
          projectId: i.projectId,
          number: i.number,
          title: i.title,
          state: i.state,
          url: i.url,
        })),
        ...prs.prs.map((p) => ({
          kind: "pr" as const,
          projectId: p.projectId,
          number: p.number,
          title: p.title,
          state: p.state,
          url: p.url,
        })),
      ];
      return items;
    },
    enabled: trigger?.kind === "item" && Boolean(projectId),
    staleTime: 30_000,
  });
  const commands = useQuery({
    queryKey: ["commands", ...sourceKey],
    queryFn: () =>
      source.kind === "session"
        ? client.listSlashCommands(source.sessionId)
        : source.provider
          ? client.listProjectSlashCommands(source.projectId, source.provider)
          : Promise.resolve([]),
    enabled: trigger?.kind === "command",
    staleTime: 60_000,
  });

  // `@thread <words>`: sessions whose title matches, plus sessions a transcript search finds
  // the words in (the FTS rails), most recent first. Picking one fetches its bounded excerpt.
  const threadQuery = trigger?.kind === "thread" ? trigger.query : "";
  const threadHits = useQuery({
    queryKey: ["thread-attach", "search", threadQuery],
    queryFn: () => client.searchTranscripts({ q: threadQuery, limit: 20 }),
    enabled: trigger?.kind === "thread" && canSearchTranscripts(threadQuery),
    staleTime: 10_000,
  });
  const hitIds = useMemo(() => {
    const ids: string[] = [];
    for (const h of threadHits.data?.hits ?? []) {
      if (!ids.includes(h.sessionId)) ids.push(h.sessionId);
    }
    return ids;
  }, [threadHits.data]);
  const missingHitIds = hitIds.filter((id) => !snapshotSessions.some((s) => s.id === id));
  const fetchedHitSessions = useQuery({
    queryKey: ["thread-attach", "sessions", missingHitIds.join(",")],
    queryFn: () => client.getSessions(missingHitIds),
    enabled: trigger?.kind === "thread" && missingHitIds.length > 0,
    staleTime: 30_000,
  });

  const items: Suggestion[] = useMemo(() => {
    if (!trigger) return [];
    if (trigger.kind === "mention") {
      return (mentions.data ?? []).map((m) => ({
        id: m.path,
        label: m.path,
        icon: m.kind,
        insert: `@${m.path}`,
      }));
    }
    if (trigger.kind === "item") {
      return rankItemCandidates(projectItems.data ?? [], trigger.query).map((c) => ({
        id: `${c.kind}-${c.number}`,
        label: `#${c.number} ${c.title}`,
        description: `${c.kind === "issue" ? "Issue" : "PR"} · ${c.state}`,
        icon: c.kind === "issue" ? ("issue" as const) : ("pr" as const),
        insert: formatItemReference(c),
        resolveInsert:
          c.kind === "issue"
            ? async () =>
                formatItemReference(c, (await client.github.issue(c.projectId, c.number)).body)
            : undefined,
      }));
    }
    if (trigger.kind === "thread") {
      const excludeId = source.kind === "session" ? source.sessionId : undefined;
      const recent = [...snapshotSessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const byTitle = rankThreadCandidates(recent, trigger.query, excludeId);
      const byId = new Map<string, Session>(recent.map((s) => [s.id, s]));
      for (const s of fetchedHitSessions.data ?? []) byId.set(s.id, s);
      const ordered: Session[] = [...byTitle];
      for (const id of hitIds) {
        const s = byId.get(id);
        if (s && s.id !== excludeId && !ordered.some((x) => x.id === s.id)) ordered.push(s);
      }
      const projectName = new Map(projects.map((p) => [p.id, p.name]));
      return ordered.slice(0, THREAD_SUGGESTION_LIMIT).map((s) => ({
        id: s.id,
        label: s.title ?? s.purpose,
        description: s.projectId ? projectName.get(s.projectId) : undefined,
        icon: "thread" as const,
        insert: threadSourceLink(s.id),
        resolveInsert: async () => threadAttachBlockFor(await client.getSessionSnapshot(s.id), s),
      }));
    }
    // `/init` (any source with a provider) and `/loop` (a session) are CodeDen's own and win
    // over a provider's commands of the same name.
    const list = commands.data ?? [];
    const ours =
      source.kind === "session"
        ? [INIT_COMMAND, LOOP_COMMAND]
        : source.provider
          ? [INIT_COMMAND]
          : [];
    const names = new Set(ours.map((c) => c.name));
    const all = [...ours, ...list.filter((c) => !names.has(c.name))];
    return rankCommands(all, trigger.query).map((c) => ({
      id: c.name,
      label: `/${c.name}`,
      description: c.description,
      icon: c.kind === "skill" ? ("skill" as const) : ("command" as const),
      insert: c.name === INIT_COMMAND.name ? INIT_PROMPT : `/${c.name}`,
    }));
  }, [
    trigger,
    mentions.data,
    projectItems.data,
    commands.data,
    snapshotSessions,
    projects,
    hitIds,
    fetchedHitSessions.data,
    source,
    client,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset selection when the query changes.
  useEffect(() => setActive(0), [trigger?.kind, trigger?.query]);

  const open = Boolean(trigger) && dismissedAt !== trigger?.start;
  const loading =
    trigger?.kind === "thread"
      ? canSearchTranscripts(threadQuery) && threadHits.isPending
      : trigger?.kind === "item"
        ? Boolean(projectId) && projectItems.isPending
        : Boolean(trigger) && (trigger?.kind === "mention" ? mentions : commands).isPending;
  return {
    trigger,
    items,
    open,
    /** The active trigger's results have not arrived yet. */
    loading,
    active,
    setActive,
    dismiss: () => setDismissedAt(trigger?.start ?? null),
    title:
      trigger?.kind === "mention"
        ? "Files"
        : trigger?.kind === "thread"
          ? "Threads"
          : trigger?.kind === "item"
            ? "Issues & pull requests"
            : "Commands & skills",
  };
}
