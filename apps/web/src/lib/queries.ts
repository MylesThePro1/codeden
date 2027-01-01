import type {
  AndroidToolchainResponse,
  GameToolchainResponse,
  GpuProbe,
  IosToolchainResponse,
  LinuxToolchainResponse,
  MinecraftToolchainResponse,
  Project,
  ProjectChecksResponse,
  Session,
  Snapshot,
} from "@codeden/contracts";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useTranscriptsStore } from "@/stores/transcripts";
import { type CodeDenClient, useClient } from "./api";
import { bounded } from "./bounded";
import { sessionLoader } from "./session-batch";
import type { TranscriptState } from "./transcript/reducer";

export const snapshotKey = ["snapshot"] as const;

/** The app snapshot (projects, sessions, inbox, automations, settings), kept live by realtime. */
export function useSnapshot() {
  const client = useClient();
  return useQuery({
    queryKey: snapshotKey,
    queryFn: () => bounded(client.getSnapshot(), "Loading the session list"),
    staleTime: Infinity,
    retry: 1,
  });
}

/**
 * Select from the snapshot with a stable fallback. The fallback stands in until the snapshot
 * loads, so a view that would say "nothing here" or "none" from an empty fallback reads
 * `useSnapshot().data` instead and shows a loading state while it is undefined (#400).
 */
export function useSnapshotData<T>(select: (s: Snapshot) => T, fallback: T): T {
  const { data } = useSnapshot();
  return data ? select(data) : fallback;
}

export const setupKey = ["setup"] as const;

/**
 * Setup detection (installed? signed in?) for agent providers and tools (§14). The server
 * caches detection, so reading it is cheap; `staleTime` limits refetching from places that only
 * need a recent answer, such as the model picker.
 */
export function useSetupStatus(opts: { staleTime?: number } = {}) {
  const client = useClient();
  return useQuery({
    queryKey: setupKey,
    queryFn: () => client.getSetupStatus(),
    // The server answers with its last result while it checks again: come back for the new one.
    refetchInterval: (q) => (q.state.data?.rechecking ? 3000 : false),
    ...(opts.staleTime !== undefined ? { staleTime: opts.staleTime } : {}),
  });
}

/** Run setup detection again now, past the server's cache, and share the answer. */
export function useRecheckSetup() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getSetupStatus({ refresh: true }),
    onSuccess: (next) => queryClient.setQueryData(setupKey, next),
  });
}

export const minecraftToolchainKey = ["minecraft-toolchain"] as const;

/** Detected Minecraft toolchain state per project (bounded server probes, cached). */
export function useMinecraftToolchain() {
  const client = useClient();
  return useQuery({
    queryKey: minecraftToolchainKey,
    queryFn: () => client.getMinecraftToolchain(),
    staleTime: 60_000,
  });
}

/** Probe again past the server's cache and share the fresh answer. */
export function useRefreshMinecraftToolchain() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getMinecraftToolchain({ refresh: true }),
    onSuccess: (next: MinecraftToolchainResponse) =>
      queryClient.setQueryData(minecraftToolchainKey, next),
  });
}

export const iosToolchainKey = ["ios-toolchain"] as const;

/** This host's iOS/macOS toolchain state (bounded server probes, cached). */
export function useIosToolchain() {
  const client = useClient();
  return useQuery({
    queryKey: iosToolchainKey,
    queryFn: () => client.getIosToolchain(),
    staleTime: 60_000,
  });
}

/** Probe again past the server's cache and share the fresh answer. */
export function useRefreshIosToolchain() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getIosToolchain({ refresh: true }),
    onSuccess: (next: IosToolchainResponse) => queryClient.setQueryData(iosToolchainKey, next),
  });
}

export const androidToolchainKey = ["android-toolchain"] as const;

/** Detected Android toolchain state per project (bounded server probes, cached). */
export function useAndroidToolchain() {
  const client = useClient();
  return useQuery({
    queryKey: androidToolchainKey,
    queryFn: () => client.getAndroidToolchain(),
    staleTime: 60_000,
  });
}

export const linuxToolchainKey = ["linux-toolchain"] as const;

/** Detected Linux toolchain state per project (bounded server probes, cached). */
export function useLinuxToolchain() {
  const client = useClient();
  return useQuery({
    queryKey: linuxToolchainKey,
    queryFn: () => client.getLinuxToolchain(),
    staleTime: 60_000,
  });
}

/** Probe again past the server's cache and share the fresh answer. */
export function useRefreshAndroidToolchain() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getAndroidToolchain({ refresh: true }),
    onSuccess: (next: AndroidToolchainResponse) =>
      queryClient.setQueryData(androidToolchainKey, next),
  });
}

export const gpuKey = ["gpu"] as const;

/** This machine's graphics adapters (bounded server probes, cached for a minute). */
export function useGpu() {
  const client = useClient();
  return useQuery({
    queryKey: gpuKey,
    queryFn: () => client.getGpu(),
    staleTime: 60_000,
  });
}

export function useRefreshLinuxToolchain() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getLinuxToolchain({ refresh: true }),
    onSuccess: (next: LinuxToolchainResponse) => queryClient.setQueryData(linuxToolchainKey, next),
  });
}

export const gameToolchainKey = ["game-toolchain"] as const;

/** Detected game engines, DCC, middleware and shader tools per project (cached probes). */
export function useGameToolchain() {
  const client = useClient();
  return useQuery({
    queryKey: gameToolchainKey,
    queryFn: () => client.getGameToolchain(),
    staleTime: 60_000,
  });
}

/** Probe again past the server's cache and share the fresh answer. */
export function useRefreshGpu() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getGpu({ refresh: true }),
    onSuccess: (next: GpuProbe) => queryClient.setQueryData(gpuKey, next),
  });
}

/** Probe again past the runner's cache and share the fresh answer. */
export function useRefreshGameToolchain() {
  const client = useClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.getGameToolchain({ refresh: true }),
    onSuccess: (next: GameToolchainResponse) => queryClient.setQueryData(gameToolchainKey, next),
  });
}

/**
 * The query holding a session the snapshot doesn't carry, fetched by id: the session, or null
 * when the server has none by that id.
 */
export const sessionRecordKey = (sessionId: string) => ["session-record", sessionId] as const;

/**
 * The query of one session fetched by id. Fetched once and kept (realtime keeps it current),
 * through the client's loader, so the lookups a render starts share one request.
 */
function sessionRecordQuery(client: CodeDenClient, sessionId: string, enabled: boolean) {
  return {
    queryKey: sessionRecordKey(sessionId),
    queryFn: () => bounded(sessionLoader(client)(sessionId), "Loading the session"),
    enabled,
    staleTime: Infinity,
    retry: false,
  };
}

/**
 * A session by id, from the snapshot, or fetched when the snapshot doesn't carry it: one
 * archived before its recent window, opened from a link, a search hit or a factory item (§6).
 * Realtime keeps the fetched copy current (`syncSessionQueries`). `loading` while fetching.
 */
export function useSessionLookup(sessionId: string | undefined): {
  session: Session | undefined;
  loading: boolean;
  error: Error | null;
  retry: () => void;
} {
  const client = useClient();
  const { data: snapshot } = useSnapshot();
  const listed = sessionId ? snapshot?.sessions.find((x) => x.id === sessionId) : undefined;
  const fetch = Boolean(sessionId && snapshot && !listed);
  const record = useQuery(sessionRecordQuery(client, sessionId ?? "", fetch));
  return {
    session: listed ?? (fetch ? (record.data ?? undefined) : undefined),
    loading: Boolean(sessionId) && (!snapshot || (fetch && record.isLoading)),
    error: fetch ? record.error : null,
    retry: () => void record.refetch(),
  };
}

/** The sessions the lookups found (a combine for `useQueries`, so it stays stable). */
function foundSessions(results: { data?: Session | null }[]): Session[] {
  return results.flatMap((r) => (r.data ? [r.data] : []));
}

/**
 * Several sessions by id, found as `useSessionLookup` finds one: from the snapshot, else
 * fetched, all of them in one request, and kept current the same way. Ids that don't exist
 * are left out. The map stays the same while what it holds doesn't change.
 */
export function useSessionLookups(sessionIds: readonly string[]): ReadonlyMap<string, Session> {
  const client = useClient();
  const { data: snapshot } = useSnapshot();
  // The ids as one value, so a new array with the same ids changes nothing.
  const key = [...new Set(sessionIds)].sort().join("\n");
  const missing = useMemo(() => {
    if (!snapshot || !key) return [];
    const listed = new Set(snapshot.sessions.map((s) => s.id));
    return key.split("\n").filter((id) => !listed.has(id));
  }, [snapshot, key]);
  const fetched = useQueries({
    queries: missing.map((id) => sessionRecordQuery(client, id, true)),
    combine: foundSessions,
  });
  return useMemo(() => {
    const found = new Map<string, Session>();
    if (!snapshot || !key) return found;
    const wanted = new Set(key.split("\n"));
    for (const s of snapshot.sessions) if (wanted.has(s.id)) found.set(s.id, s);
    for (const s of fetched) found.set(s.id, s);
    return found;
  }, [snapshot, key, fetched]);
}

export const delegateChildrenKey = (sessionId: string) => ["delegate-children", sessionId] as const;

/**
 * Delegate children of a parent session (read-only). Polled until every child has delivered its
 * result (then the list is final); a session with no children yet keeps polling so the first
 * delegation shows up.
 */
export function useDelegateChildren(sessionId: string | undefined) {
  const client = useClient();
  return useQuery({
    queryKey: delegateChildrenKey(sessionId ?? ""),
    queryFn: () =>
      bounded(client.getDelegateChildren(sessionId ?? ""), "Loading delegate children"),
    enabled: Boolean(sessionId),
    refetchInterval: (query) => {
      const children = query.state.data;
      if (children && children.length > 0 && children.every((c) => c.record.state === "delivered"))
        return false;
      return 3000;
    },
    staleTime: 1000,
  });
}

export function useSession(sessionId: string | undefined): Session | undefined {
  return useSessionLookup(sessionId).session;
}

export function useProject(projectId: string | null | undefined): Project | undefined {
  return useSnapshotData((s) => s.projects.find((x) => x.id === projectId), undefined);
}

/**
 * Whether a session's project is archived, which makes its sessions read-only. The snapshot
 * lists active projects only and a project is archived, never deleted, so a project id it no
 * longer holds is an archived one. False without a project and while the snapshot loads.
 */
export function useProjectArchived(projectId: string | null | undefined): boolean {
  return useSnapshotData(
    (s) => Boolean(projectId) && !s.projects.some((x) => x.id === projectId),
    false,
  );
}

const NO_CHECKS: ProjectChecksResponse = { checks: [], problems: [], suggestion: null };

/**
 * The project's checks a new session would freeze (§9 Project checks), read from its
 * `.codeden/project.json`, with what is wrong with the file and the detected-type suggestion;
 * empty while loading and when it has none. Read again when the New session view opens, so an
 * edit to the file shows up.
 */
export function useProjectChecks(projectId: string): ProjectChecksResponse {
  const client = useClient();
  const { data } = useQuery({
    queryKey: ["project-checks", projectId] as const,
    queryFn: () => client.listProjectChecks(projectId),
    staleTime: 30_000,
    // A server restart mid-request must not hide the option until the view opens again.
    retry: 3,
  });
  return data ?? NO_CHECKS;
}

/** Root turns a transcript opens with, and each page of earlier ones adds. */
export const TRANSCRIPT_PAGE_TURNS = 20;

/**
 * Load a session's transcript into the live store and return it. Only its latest root turns are
 * fetched (`turns`, a page by default), reaching back to `item` when given (a search hit), so a
 * long-lived session never downloads its whole history; `useEarlierTurns` adds earlier pages.
 * Every caller shares the session's one transcript in the store.
 */
export function useTranscript(
  sessionId: string | undefined,
  opts: { turns?: number; item?: string } = {},
): {
  transcript: TranscriptState | undefined;
  /**
   * Whether the transcript is as the server has it. False while it is only what was loaded on an
   * earlier look, or before the connection was lost; the update that makes it true brings what was
   * said since, all at once.
   */
  isCurrent: boolean;
  isLoading: boolean;
  error: Error | null;
  retry: () => void;
} {
  const client = useClient();
  const queryClient = useQueryClient();
  const turns = opts.turns ?? TRANSCRIPT_PAGE_TURNS;
  const item = opts.item;
  const query = useQuery({
    queryKey: ["session", sessionId, turns, item ?? null],
    queryFn: () =>
      bounded(
        client.getSessionSnapshot(sessionId ?? "", { turns, ...(item ? { item } : {}) }),
        "Loading the transcript",
      ),
    enabled: Boolean(sessionId),
    staleTime: Infinity,
    retry: 1,
  });
  const resynced = useRef(false);
  useEffect(() => {
    if (!query.data) return;
    useTranscriptsStore.getState().load(query.data, { replace: resynced.current });
    resynced.current = false;
  }, [query.data]);
  // Live updates: watch the transcript from the snapshot's seq (§6).
  const seq = query.data?.seq;
  useEffect(() => {
    if (!sessionId || seq === undefined) return;
    const watched = useTranscriptsStore.getState().watch(sessionId);
    const off = client.watchSession(sessionId, seq, (msg) => {
      if (msg.type === "transcript") useTranscriptsStore.getState().applyTranscript(msg);
      else {
        resynced.current = true;
        void queryClient.invalidateQueries({ queryKey: ["session", sessionId] });
      }
    });
    return () => {
      off();
      watched();
    };
  }, [client, queryClient, sessionId, seq]);
  const transcript = useTranscriptsStore((s) => (sessionId ? s.byId[sessionId] : undefined));
  const isCurrent = useTranscriptsStore((s) => Boolean(sessionId && s.current[sessionId]));
  return {
    transcript,
    isCurrent,
    isLoading: query.isLoading,
    error: query.error,
    retry: () => void query.refetch(),
  };
}

/** The root turns before a loaded transcript's earliest one, and loading them a page at a time. */
export interface EarlierTurns {
  /** How many there are on the server (0 once the whole thread is loaded). */
  count: number;
  loading: boolean;
  /** Load the page before the earliest loaded turn into the session's transcript. */
  load: () => void;
}

/** Earlier root turns of a session's loaded transcript (scrolling up a long session). */
export function useEarlierTurns(sessionId: string): EarlierTurns {
  const client = useClient();
  const count = useTranscriptsStore((s) => s.byId[sessionId]?.earlierTurns ?? 0);
  const page = useMutation({
    mutationFn: async () => {
      const t = useTranscriptsStore.getState().byId[sessionId];
      const before = t?.rootThreadId ? t.threads[t.rootThreadId]?.turnIds[0] : undefined;
      if (!t || !before || t.earlierTurns === 0) return;
      const snap = await bounded(
        client.getSessionSnapshot(sessionId, { turns: TRANSCRIPT_PAGE_TURNS, before }),
        "Loading earlier turns",
      );
      useTranscriptsStore.getState().load(snap);
    },
    onError: (error) => toast.error("Couldn't load earlier turns", { description: error.message }),
  });
  return {
    count,
    loading: page.isPending,
    load: () => {
      if (!page.isPending) page.mutate();
    },
  };
}
