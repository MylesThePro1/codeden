import { BrowserElementRef, MAX_SELECT_VALUES } from "@codeden/contracts";
import { z } from "zod";
import { errorMessage } from "../../services/errors";
import { type AnyServerTool, defineTool, type ServerToolContext, ToolError } from "../define";
import {
  browserClick,
  browserNavigate,
  browserPress,
  browserType,
  browserWait,
  tabId,
  waitTimedOut,
} from "./browser";
import { browserFind, browserSnapshot } from "./browser-read";
import { browserSelect } from "./browser-select";
import { browserHover } from "./browser-tabs";

/** Most steps in one batch: a long form, not a whole test plan. */
const MAX_STEPS = 25;
/**
 * Longest a whole batch may take. Agents' own limit for a tool call is 10 minutes
 * (`toolTimeoutSec`), and a call cut off there says nothing about what was done.
 */
const DEADLINE_MINUTES = 4;
export const BATCH_DEADLINE_MS = DEADLINE_MINUTES * 60_000;

/** What a step does, by the tool that does it: a step takes that tool's own arguments. */
const STEPS = {
  navigate: browserNavigate,
  click: browserClick,
  type: browserType,
  press: browserPress,
  hover: browserHover,
  select: browserSelect,
  wait: browserWait,
  snapshot: browserSnapshot,
  find: browserFind,
} as const satisfies Record<string, AnyServerTool>;

type StepName = keyof typeof STEPS;

/** The tools' arguments in one flat shape: far shorter to list than nine schemas. */
const Step = z.object({
  do: z.enum(Object.keys(STEPS) as [StepName, ...StepName[]]),
  ref: BrowserElementRef.optional().describe("click, type, hover, select, snapshot"),
  text: z.string().max(100_000).optional().describe("type: the text; wait, find: text to look for"),
  submit: z.boolean().optional().describe("type: press Enter afterwards"),
  key: z.string().min(1).max(60).optional().describe("press"),
  values: z
    .array(z.string().max(1_000))
    .min(1)
    .max(MAX_SELECT_VALUES)
    .optional()
    .describe("select: option labels or values"),
  url: z.string().min(1).max(8_000).optional().describe("navigate"),
  selector: z.string().min(1).optional().describe("wait: until it is visible"),
  timeoutMs: z.int().min(1).max(60_000).optional().describe("wait"),
  role: z.string().max(40).optional().describe("find"),
  depth: z.int().min(1).max(50).optional().describe("snapshot"),
});
type Step = z.infer<typeof Step>;

/** `type e5`: a step in the words of its result. */
const label = (step: Step) => [step.do, step.ref ?? step.key ?? step.url].filter(Boolean).join(" ");

/**
 * A step's arguments for its tool, or what is wrong with them. A field the tool doesn't take is
 * refused rather than dropped: the agent meant something by it.
 */
function argumentsOf(step: Step, tab: string | undefined): { args?: object; problem?: string } {
  const { do: name, ...fields } = step;
  const tool = STEPS[name];
  const given = Object.entries(fields).filter(([, value]) => value !== undefined);
  const extra = given.map(([key]) => key).filter((key) => !(key in tool.input.shape));
  if (extra.length > 0) return { problem: `${name} takes no ${extra.join(" or ")}` };
  const parsed = tool.input.safeParse({ ...Object.fromEntries(given), tabId: tab });
  if (parsed.success) return { args: parsed.data };
  const problems = parsed.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean));
  return { problem: problems.map((p) => p.join(": ")).join("; ") };
}

/** `steps 2 to 5`, or `step 5`. */
const range = (from: number, to: number) =>
  from === to ? `step ${from}` : `steps ${from} to ${to}`;

/**
 * `browser_batch` (§12.2): several browser steps in one call, such as filling a form and
 * submitting it. Each step is the tool of its name, with the same checks, waiting and result.
 * They run in order, and the first that fails ends the batch: later steps were planned for a page
 * that isn't there.
 */
export const browserBatch = defineTool({
  name: "browser_batch",
  description: `Run several browser steps in one call, in order, e.g. fill in a form and submit it: [{"do":"type","ref":"e5","text":"Ada"},{"do":"select","ref":"e7","values":["Netherlands"]},{"do":"click","ref":"e9"},{"do":"snapshot"}]. Each step works like the browser tool of that name and waits for the page to settle. The first step that fails (or a wait that times out) stops the batch, and the result says which one and why. A batch has ${DEADLINE_MINUTES} minutes in all. Use it when you already know the refs; end with a snapshot or find step to see the outcome.`,
  roles: ["agent"],
  scope: "session",
  input: z.object({ steps: z.array(Step).min(1).max(MAX_STEPS), tabId }),
  handler: async ({ steps, tabId: tab }, ctx) => {
    const planned = steps.map((step) => ({ step, ...argumentsOf(step, tab) }));
    const wrong = planned.flatMap(({ step, problem }, i) =>
      problem ? [`- Step ${i + 1} (${label(step)}): ${problem}`] : [],
    );
    if (wrong.length > 0) {
      throw new ToolError(`Nothing was done. Fix these steps:\n${wrong.join("\n")}`);
    }
    const done: string[] = [];
    const stop = stopSignal(ctx.signal);
    try {
      for (const [i, { step, args }] of planned.entries()) {
        try {
          const result = await unlessStopped(stop.signal, () => runStep(step.do, args, ctx));
          done.push(`${i + 1}. ${result.replaceAll("\n", "\n   ")}`);
        } catch (error) {
          const reason = errorMessage(error).replace(/\.$/, "");
          const failed = `${i + 1}. FAILED (${label(step)}): ${reason}.`;
          const skipped = i + 1 < steps.length ? [`Not run: ${range(i + 2, steps.length)}.`] : [];
          throw new ToolError([...done, failed, ...skipped].join("\n"));
        }
      }
      return done.join("\n");
    } finally {
      stop.clear();
    }
  },
});

/** Stops a batch when its call is cancelled or its time is up, with the reason. */
function stopSignal(call: AbortSignal): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const cancel = () => controller.abort("the call was cancelled");
  const timer = setTimeout(
    () => controller.abort(`the batch ran out of its ${DEADLINE_MINUTES} minutes`),
    BATCH_DEADLINE_MS,
  );
  if (call.aborted) cancel();
  else call.addEventListener("abort", cancel, { once: true });
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      call.removeEventListener("abort", cancel);
    },
  };
}

/** The step's result, or the reason the batch stopped, whichever is first. */
function unlessStopped<T>(signal: AbortSignal, step: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(new ToolError(`${signal.reason} before it`));
  return new Promise((resolve, reject) => {
    const stop = () =>
      reject(new ToolError(`${signal.reason} while this step ran; it may still finish`));
    signal.addEventListener("abort", stop, { once: true });
    step()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

async function runStep(
  name: StepName,
  args: object | undefined,
  ctx: ServerToolContext<"session">,
): Promise<string> {
  const tool: AnyServerTool = STEPS[name];
  const result = String(await tool.handler(args, ctx as never));
  // A wait on its own reports a timeout as its answer; here the next steps depend on it.
  if (waitTimedOut(result)) throw new ToolError("timed out before it matched");
  return result;
}
