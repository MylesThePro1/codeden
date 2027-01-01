import type { FactoryItem, FactoryLoop, Project } from "@codeden/contracts";
import { errorMessage } from "../errors";
import { chooseBuilderForItem } from "./agent-choice";
import type { FactoryContext } from "./context";
import { briefLessons } from "./lessons";
import { fallbackText, recordModelFallback } from "./model-warning";
import { failItem } from "./outcomes";
import { freezeProjectChecks } from "./project-checks";

/**
 * Start the project's routed agent for an item; returns the new session id when it started, or
 * null when it waits, fails or overlaps running work. Docs items build on the docs builder when
 * one is chosen, and feature Analyze or spec-revision steps use the configured spec agent
 * (`agent-choice.ts`).
 */
export async function startBuilder(
  ctx: FactoryContext,
  project: Project,
  item: FactoryItem,
  vision: string,
  loop: FactoryLoop,
  purpose: "build" | "spec" = "build",
): Promise<string | null> {
  const {
    choice: agentChoice,
    routedLabel,
    notice,
    fallback,
    failure,
  } = await chooseBuilderForItem(
    ctx,
    project,
    item,
    loop.tuning,
    purpose,
    item.trust === "trusted" && !!item.issue,
  );
  if (failure) {
    // A saved model the provider no longer offers, with nothing else ready: no session can
    // start, so the item says why instead of failing one dead session after another.
    failItem(ctx, loop, item, failure, { countsAsFailure: false });
    return null;
  }
  if ("waiting" in agentChoice) {
    ctx.store.updateItem(item.id, (i) => ({ ...i, note: agentChoice.waiting }));
    return null;
  }
  const { provider } = agentChoice;
  try {
    const lessons = await briefLessons(ctx, item);
    const res = await ctx.sessions.startBuilder(item, vision, agentChoice, lessons);
    if (res.status === "conflict") {
      const other = res.existing.map((w) => w.workKey).join(", ");
      ctx.store.updateItem(item.id, (i) => ({
        ...i,
        note: `Waiting: overlaps running work (${other})`,
      }));
      return null;
    }
    if (res.status !== "started" && res.status !== "queued") return null;
    const session = ctx.repo.find(res.sessionId)?.session;
    if (fallback) recordModelFallback(ctx, item, fallback);
    const previous = item.builderSessionId;
    // A feature's Analyze step, or a requested spec revision: record what ran the spec.
    const specStep = purpose === "spec" || (item.type === "feature" && !item.investigation);
    ctx.store.updateItem(item.id, (i) => ({
      ...i,
      stage: "building",
      builderSessionId: res.sessionId,
      pr: null,
      builderProvider: session?.provider ?? (provider === "auto" ? null : provider),
      ...(specStep
        ? {
            specSessionId: res.sessionId,
            specProvider: session?.provider ?? (provider === "auto" ? null : provider),
            specModel: session?.model ?? null,
          }
        : {}),
      builderLabelRule: routedLabel,
      earlierSessionIds:
        previous && previous !== res.sessionId
          ? [...new Set([...i.earlierSessionIds, previous])]
          : i.earlierSessionIds,
      note: [notice, fallback ? fallbackText(fallback) : null].filter(Boolean).join(" · ") || null,
    }));
    // The project's checks, from its main checkout: the PR branch can't change its own gate.
    freezeProjectChecks(ctx, project, ctx.store.item(item.id) ?? item, loop.tuning);
    return res.sessionId;
  } catch (error) {
    ctx.store.updateItem(item.id, (i) => ({
      ...i,
      note: `Build not started: ${errorMessage(error)}`,
    }));
    return null;
  }
}
