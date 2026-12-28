import {
  cleanLessons,
  FactoryAlreadyOnBaseReport,
  FactoryAnalysisReport,
  FactoryReproductionReport,
  ReviewVerdictSubmission,
  type Session,
  truncateReviewSummary,
} from "@codeden/contracts";
import { reportAlreadyOnBase } from "./already-on-base";
import type { FactoryContext } from "./context";
import { submitReview, withKeptLessons } from "./decisions";
import { keepLessons } from "./lessons";
import { reportReproduction, submitAnalysis } from "./pipeline";

/**
 * Plain replies: how a factory agent reports a step when its provider's sessions cannot call
 * CodeDen's tools (`capabilities.mcp` false, e.g. Freebuff). Its brief asks for the same data
 * the tool would take, as a fenced json block at the end of the reply; when the turn ends, the
 * loop takes the block and runs the same code the tool call would have.
 */

/** Whether `provider`'s sessions cannot call CodeDen's tools, so briefs ask for plain replies. */
export function plainReplies(ctx: FactoryContext, provider: string): boolean {
  return ctx.sessions.plain(provider);
}

/** One block of a plain reply, as the brief asked for it. */
export interface PlainReply {
  tool: string;
  args: Record<string, unknown>;
}

/**
 * The last fenced json block of a reply, when it names a tool and gives an object of arguments.
 * Null when the reply has none: the caller nudges with the format again.
 */
export function plainReply(text: string): PlainReply | null {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)];
  for (const block of blocks.reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block[1] ?? "");
    } catch {
      continue;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { tool?: unknown }).tool === "string" &&
      (parsed as { tool?: unknown }).tool &&
      typeof (parsed as { args?: unknown }).args === "object" &&
      (parsed as { args?: unknown }).args !== null
    ) {
      return {
        tool: (parsed as { tool: string }).tool,
        args: (parsed as { args: Record<string, unknown> }).args,
      };
    }
  }
  return null;
}

/** The reply that could hold a plain tool call: written after `since`, or null. */
function reply(ctx: FactoryContext, session: Session, since: string): PlainReply | null {
  const text = ctx.repo.lastReplySince(session, since);
  return text ? plainReply(text) : null;
}

/** A plain step taken, as the tool call's own answer says it: recorded, and the agent told. */
export interface PlainTaken {
  recorded: boolean;
}

/**
 * The reviewer's verdict from its last reply, recorded like `factory_submit_review` would: the
 * same settle, the same care for a late verdict and for lessons. False when nothing was
 * recorded — no block, one that doesn't parse, or a refusal the reviewer is told about.
 */
export async function takePlainReview(
  ctx: FactoryContext,
  session: Session,
  since: string,
): Promise<boolean> {
  const found = reply(ctx, session, since);
  if (found?.tool !== "factory_submit_review") return false;
  const parsed = ReviewVerdictSubmission.safeParse(found.args);
  if (!parsed.success) return false;
  const verdict = {
    ...parsed.data,
    summary: truncateReviewSummary(parsed.data.summary),
    lessons: cleanLessons(parsed.data.lessons),
  };
  try {
    const { forward, item, ...res } = submitReview(ctx, session, verdict);
    const kept = await keepLessons(ctx, item, verdict.lessons);
    await tell(ctx, session.id, withKeptLessons(res, kept).message);
    // A verdict that came after a revise round started: its findings go to the author.
    if (forward) await tell(ctx, forward.sessionId, forward.text);
    return res.recorded;
  } catch (error) {
    // The tool call would have been refused the same way: the reviewer is told, and can fix it.
    await tell(ctx, session.id, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** The analysis of a feature's builder, as `factory_submit_analysis` would record it. */
export async function takePlainAnalysis(
  ctx: FactoryContext,
  session: Session,
  since: string,
): Promise<PlainTaken> {
  const found = reply(ctx, session, since);
  if (found?.tool !== "factory_submit_analysis") return { recorded: false };
  const parsed = FactoryAnalysisReport.safeParse(found.args);
  if (!parsed.success) return { recorded: false };
  try {
    const res = await submitAnalysis(ctx, session, parsed.data);
    await tell(ctx, session.id, res.next);
    return res;
  } catch (error) {
    await tell(ctx, session.id, error instanceof Error ? error.message : String(error));
    return { recorded: false };
  }
}

/** A rebuilding builder's already-on-base report, as `factory_report_already_on_base` would. */
export async function takePlainAlreadyOnBase(
  ctx: FactoryContext,
  session: Session,
  since: string,
): Promise<PlainTaken> {
  const found = reply(ctx, session, since);
  if (found?.tool !== "factory_report_already_on_base") return { recorded: false };
  const parsed = FactoryAlreadyOnBaseReport.safeParse(found.args);
  if (!parsed.success) return { recorded: false };
  try {
    const res = await reportAlreadyOnBase(ctx, session, parsed.data);
    await tell(ctx, session.id, res.next);
    return res;
  } catch (error) {
    await tell(ctx, session.id, error instanceof Error ? error.message : String(error));
    return { recorded: false };
  }
}

/** The reproduction report of a bug's builder, as `factory_report_reproduction` would. */
export async function takePlainReproduction(
  ctx: FactoryContext,
  session: Session,
  since: string,
): Promise<PlainTaken> {
  const found = reply(ctx, session, since);
  if (found?.tool !== "factory_report_reproduction") return { recorded: false };
  const parsed = FactoryReproductionReport.safeParse(found.args);
  if (!parsed.success) return { recorded: false };
  try {
    const res = await reportReproduction(ctx, session, parsed.data);
    await tell(ctx, session.id, res.next);
    return res;
  } catch (error) {
    await tell(ctx, session.id, error instanceof Error ? error.message : String(error));
    return { recorded: false };
  }
}

/** Tell the session what its step came to, as the tool call's result would have. */
async function tell(
  ctx: FactoryContext,
  sessionId: string,
  text: string | undefined,
): Promise<void> {
  if (!text) return;
  try {
    await ctx.sessions.message(sessionId, text);
  } catch {
    // The session is gone or busy in a way that can't take it: the loop's next step tells it.
  }
}
