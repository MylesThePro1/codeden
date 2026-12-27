import {
  type DenSnapshot,
  type InboxItem,
  isFactoryMode,
  type Snapshot,
  stillRunningInboxId,
} from "@codeden/contracts";
import { useEffect, useMemo, useState } from "react";
import { useAgentActivity } from "@/components/factory-view/floor/use-activity";
import { useRoleSession } from "@/components/orchestration/role-session";
import { type CodeDenClient, useClient } from "@/lib/api";
import type { useDen } from "@/lib/den";
import { useEarlierTurns, useSnapshot, useTranscript } from "@/lib/queries";
import { useConnectionStore } from "@/stores/connection";
import { actOf } from "./activity";
import { waitsElsewhere } from "./elsewhere";
import { LiveEngine } from "./engine";
import { resumeFactories, stopFactories } from "./kill-switch";
import type { DenPage, LiveNeed, SettlingCall } from "./needs";
import { useOpenRequests, useOpenSpecs } from "./use-open-requests";

/** An answer given in the Den, by the same calls as the cards of the full app. */
async function settle(client: CodeDenClient, call: SettlingCall) {
  switch (call.do) {
    case "respond":
      return client.respond(call.sessionId, call.requestId, call.response);
    case "retry":
      await client.factory.retry(call.projectId, call.itemId, {});
      return;
    case "dismiss":
      await client.factory.dismiss(call.projectId, call.itemId);
      return;
    case "approve_spec":
      await client.factory.decideSpec(call.projectId, call.itemId, {
        decision: "approve",
        version: call.version,
      });
      return;
    case "change_spec":
      await client.factory.decideSpec(call.projectId, call.itemId, {
        decision: "request_changes",
        feedback: call.feedback,
        version: call.version,
      });
      return;
    case "merge": {
      const { merged } = await client.github.merge(call.prId, { method: "squash", sha: call.sha });
      if (!merged) throw new Error("The pull request didn't merge.");
      return;
    }
    case "close_pull_request":
      await client.github.closePr(call.prId);
  }
}

/** The managers of the factory projects, by session, with their project's name. */
function managersOf(app: Snapshot | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const project of app?.projects ?? []) {
    const id = app?.roleSessions?.pms[project.id];
    if (id && isFactoryMode(project.autonomyMode)) out.set(id, project.name);
  }
  return out;
}

const workingSessions = (den: DenSnapshot | undefined) =>
  den?.items.flatMap((i) => (i.working && i.activeSessionId ? [i.activeSessionId] : [])) ?? [];

/** Whether the connection to the server is gone: from when it closes until it is open again. */
function useCutOff(): boolean {
  const socket = useConnectionStore((s) => s.socket);
  const [cutOff, setCutOff] = useState(false);
  useEffect(() => {
    if (socket !== "connecting") setCutOff(socket === "closed");
  }, [socket]);
  return cutOff;
}

/** The same list for as long as it holds the same items: the app's snapshot changes all the time. */
function useElsewhere(app: Snapshot | undefined, den: DenSnapshot | undefined): InboxItem[] {
  const [kept, setKept] = useState<InboxItem[]>([]);
  const waiting = useMemo(() => (app ? waitsElsewhere(app, den) : []), [app, den]);
  const isSame = kept.length === waiting.length && kept.every((i, at) => i.id === waiting[at]?.id);
  if (!isSame) setKept(waiting);
  return isSame ? kept : waiting;
}

export interface LiveDen {
  engine: LiveEngine;
  /** Everything a world opens with has arrived. */
  ready: boolean;
  error: Error | null;
  /** How many projects are factories; undefined until that is known. */
  factories: number | undefined;
  /** All of them, whichever is shown. */
  snapshot: DenSnapshot | undefined;
}

/** CodeDen's real data, for as long as the Den is on screen (§13). */
export function useLiveEngine({
  den,
  scope,
  newSince,
  show,
  startNew,
  leaveNew,
  open,
}: {
  den: ReturnType<typeof useDen>;
  /** The one factory to show, by id; null: all of them. */
  scope: string | null;
  show: (projectId: string | null) => void;
  /** Since when a new project is being set up (`model/scope.ts`), and the ways in and out. */
  newSince: number | null;
  startNew: (now: () => number) => void;
  leaveNew: () => void;
  /** Shows what an option opens. */
  open: (page: DenPage, need: LiveNeed, engine: LiveEngine) => void;
}): LiveDen {
  const client = useClient();
  const { data: app } = useSnapshot();
  const snapshot = den.data;
  const refetch = den.refetch;
  const cutOff = useCutOff();
  // A snapshot that can't be read any more is as old as one behind a lost connection.
  const offline = cutOff || den.isError;
  // Nothing may have changed meanwhile, but only a fresh answer says so.
  useEffect(() => {
    if (!cutOff) return;
    return () => void refetch();
  }, [cutOff, refetch]);

  const orchestrator = useRoleSession("orchestrator", null);
  const orchestratorId = orchestrator?.id ?? null;
  const chat = useTranscript(orchestratorId ?? undefined);
  const earlier = useEarlierTurns(orchestratorId ?? "");

  const managers = useMemo(() => managersOf(app), [app]);
  const askers = useMemo(
    () => [
      ...(orchestratorId ? [orchestratorId] : []),
      ...managers.keys(),
      ...(snapshot?.items.flatMap((i) => i.activeSessionId ?? []) ?? []),
    ],
    [orchestratorId, managers, snapshot],
  );
  const requests = useOpenRequests(askers);
  const specs = useOpenSpecs(snapshot);
  const elsewhere = useElsewhere(app, snapshot);
  const isStuck =
    app?.projects.some((p) => app.inbox.some((i) => i.id === stillRunningInboxId(p.id))) ?? false;

  const actions = {
    send: async (text: string) => {
      const shown = newSince !== null ? { newProject: true } : scope ? { about: scope } : {};
      await client.orchestration.send("orchestrator", null, { text }, "queue", shown);
    },
    call: (call: SettlingCall) => settle(client, call),
    stop: (how: "drain" | "now", projectId: string | null) => stopFactories(client, how, projectId),
    resume: (projectId: string | null) => resumeFactories(client, projectId),
    show,
    startNew: () => startNew(engine.now),
    leaveNew,
    open: (page: DenPage, need: LiveNeed) => open(page, need, engine),
    loadEarlier: earlier.load,
    refresh: () => void refetch(),
  };
  // The engine outlives renders, so it calls through to the latest actions.
  const [latest] = useState(() => ({ actions }));
  latest.actions = actions;
  const [engine, setEngine] = useState(() => newEngine(latest));
  useEffect(() => {
    // React may run an effect again after its cleanup (Strict Mode): then a fresh one is needed.
    if (engine.destroyed) setEngine(newEngine(latest));
    return () => engine.destroy();
  }, [engine, latest]);

  // An orchestrator that never spoke has no transcript yet, and one that can't be read must not
  // keep the factories out of sight.
  const ready =
    app !== undefined &&
    snapshot !== undefined &&
    (orchestratorId === null || chat.transcript !== undefined || chat.error !== null);
  const { transcript } = chat;
  const [shown, setShown] = useState<LiveEngine | null>(null);
  useEffect(() => {
    if (!ready || !snapshot || engine.destroyed) return;
    const chatOf = { orchestratorId, transcript };
    const said = { elsewhere, isStuck, offline };
    engine.update({ snapshot, scope, newSince, requests, specs, managers, ...said, ...chatOf });
    setShown(engine);
  }, [
    engine,
    ready,
    snapshot,
    scope,
    newSince,
    requests,
    specs,
    managers,
    elsewhere,
    isStuck,
    offline,
    orchestratorId,
    transcript,
  ]);

  const activity = useAgentActivity(useMemo(() => workingSessions(snapshot), [snapshot]));
  useEffect(() => {
    const told = new Map<string, string>();
    const off = activity.subscribe(() => {
      for (const work of engine.state.works) {
        const sessionId = work.raw.activeSessionId;
        const latestAct = activity.get(sessionId).history[0];
        if (!sessionId || !latestAct || told.get(sessionId) === latestAct.itemId) continue;
        told.set(sessionId, latestAct.itemId);
        engine.activity(sessionId, actOf(latestAct));
      }
    });
    return () => void off();
  }, [activity, engine]);

  return {
    engine,
    ready: shown === engine,
    error: den.error,
    factories: snapshot?.projects.length,
    snapshot,
  };
}

/** Actions are read when they are used, so the engine never holds on to a render's. */
function newEngine(latest: { actions: ConstructorParameters<typeof LiveEngine>[0] }): LiveEngine {
  return new LiveEngine({
    send: (text) => latest.actions.send(text),
    call: (call) => latest.actions.call(call),
    stop: (how, projectId) => latest.actions.stop(how, projectId),
    resume: (projectId) => latest.actions.resume(projectId),
    show: (projectId) => latest.actions.show(projectId),
    startNew: () => latest.actions.startNew(),
    leaveNew: () => latest.actions.leaveNew(),
    open: (page, need) => latest.actions.open(page, need),
    loadEarlier: () => latest.actions.loadEarlier(),
    refresh: () => latest.actions.refresh(),
  });
}
