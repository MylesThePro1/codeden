import {
  type FactoryOverview,
  type FactoryOverviewEntry,
  isActiveSession,
  isFactoryMode,
  type Project,
} from "@codeden/contracts";
import { budgetSpend, type FactoryContext } from "./context";
import { drainStatus } from "./drain";
import { localDay } from "./policy";
import { isFactorySession } from "./sessions";
import { ACTIVE_STAGES, WAITING_STAGES } from "./store";
import { wipOf } from "./wip";

/**
 * The Giga-Factory overview (upstream #573, fork #190): every factory project as one light row,
 * so all factories are visible at once. A read model: it changes nothing and calls no GitHub -
 * per project it reads the loop, the item counts, the working sessions and today's spend, and
 * leaves out what `FactoryStatus` carries for one project (items, PRs, costs, merge checks).
 */
export function factoryOverview(ctx: FactoryContext, projects: Project[]): FactoryOverview {
  const now = ctx.now();
  const today = localDay(now);
  const globalKillSwitch = ctx.settings.get().factory.killSwitch;
  return {
    generatedAt: now.toISOString(),
    globalKillSwitch,
    factories: projects
      .filter((p) => isFactoryMode(p.autonomyMode) && !p.archivedAt)
      .map((p) => overviewEntry(ctx, p, today, now, globalKillSwitch)),
  };
}

function overviewEntry(
  ctx: FactoryContext,
  project: Project,
  today: string,
  now: Date,
  globalKillSwitch: boolean,
): FactoryOverviewEntry {
  const loop = ctx.store.loopOrNew(project.id, now);
  const working = ctx.sessions.agents(project.id).filter(isActiveSession);
  const wip = wipOf(ctx, project, loop);
  const spend = budgetSpend(ctx, project.id, today, project.factoryLimits, loop.budgetReset);
  return {
    projectId: project.id,
    name: project.name,
    mode: project.autonomyMode,
    loopState: project.killSwitch || globalKillSwitch ? "stopped" : loop.state,
    pausedReason: loop.pausedReason,
    drainInFlight: drainStatus(ctx, project.id, loop)?.inFlight ?? null,
    resumeAfterRestart: loop.resumeAfterRestart,
    killSwitch: project.killSwitch,
    backlog: ctx.store.items(project.id, WAITING_STAGES).length,
    inProgress: ctx.store.items(project.id, ACTIVE_STAGES).length,
    activeSessions: working.length,
    factorySessions: working.filter(isFactorySession).length,
    agentLimit: project.factoryLimits.maxConcurrentSessions,
    openPrs: wip.openPrs,
    prLimit: wip.limit,
    holding: wip.holding,
    spendToday: { usd: Math.round(spend.usd * 10_000) / 10_000, tokens: spend.tokens },
    budget: project.factoryLimits.dailyBudget,
    mergesToday: loop.day === today ? loop.mergesToday : 0,
    consecutiveFailures: loop.consecutiveFailures,
    scoutPhase:
      project.autonomyMode === "dark_factory" ? (loop.scout.round?.phase ?? "idle") : null,
    lastTickAt: ctx.store.lastTick(project.id) ?? loop.lastTickAt,
  };
}
