import {
  BACKGROUND_DEFAULT_TIMEOUT_MS,
  BACKGROUND_MAX_TIMEOUT_MS,
  type BackgroundCommand,
} from "@codeden/contracts";
import { z } from "zod";
import { errorMessage } from "../../services/errors";
import { defineTool, ToolError } from "../define";
import { forSession } from "./factory/shared";

/**
 * Background commands (#86, §7.1): `run_background` starts a long-running command in the
 * session's folder and returns its id at once — the runner owns the tree, and CodeDen wakes
 * the session with the result when it ends, between turns, instead of the turn blocking (or
 * the command dying at a timeout). Listed only where the session's provider reports
 * `backgroundShell` (honest capabilities, Principle 5).
 */
const backgroundAvailable = forSession((services, sessionId) => {
  const session = services.sessionRepo.find(sessionId)?.session;
  if (!session) return false;
  return (
    services.runners
      .forSession(sessionId)
      .providers()
      .find((p) => p.id === session.provider)?.capabilities.backgroundShell === true
  );
});

/** Run `fn`, turning a service failure into the tool error the agent reads. */
async function asTool<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new ToolError(errorMessage(error));
  }
}

/** A command's state and output tail, as the agent reads it. */
function describe(command: BackgroundCommand): string {
  const bits = [
    `id ${command.id}`,
    `label "${command.label}"`,
    `command \`${command.command}\``,
    `state ${command.state}`,
  ];
  if (command.state !== "running") {
    bits.push(`exit ${command.exitCode ?? "—"}`);
  }
  if (command.outputTail) {
    bits.push(`${command.outputTruncated ? "Output tail" : "Output"}:\n${command.outputTail}`);
  }
  return bits.join("\n");
}

/** `run_background` (#86): start now, be woken with the result when it ends. */
export const runBackground = defineTool({
  name: "run_background",
  description:
    "Start a long-running command (a build, a test suite, a dev server) in your session's folder and return its id immediately, without blocking this turn. The command keeps running after your turn ends; CodeDen sends you a completion notice with its output (the tail, with the full log as an artifact) when it finishes. At most 2 run at once per session (1 while the machine is busy): a call past the cap is refused naming it. Poll with background_poll, stop with background_stop. Stopping or archiving your session kills its trees.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: backgroundAvailable,
  input: z.object({
    command: z.string().min(1).describe("The shell command line to run in your session's folder"),
    label: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Short name for notices (defaults to the command line)"),
    timeoutSec: z
      .int()
      .positive()
      .max(BACKGROUND_MAX_TIMEOUT_MS / 1000)
      .optional()
      .describe("Kill the command's tree after this many seconds (default 1 hour)"),
  }),
  handler: async (input, { services, sessionId }) =>
    asTool(async () => {
      const command = await services.backgrounds.startCommand(sessionId, {
        command: input.command,
        ...(input.label ? { label: input.label } : {}),
        timeoutMs: input.timeoutSec ? input.timeoutSec * 1000 : BACKGROUND_DEFAULT_TIMEOUT_MS,
      });
      return `Started background command ${command.id} ("${command.label}"). It keeps running after this turn; you will get a completion notice with its output when it ends. Poll it with background_poll, stop it with background_stop.`;
    }),
});

/** `background_poll` (#86): a running or finished command's state and output tail. */
export const backgroundPoll = defineTool({
  name: "background_poll",
  description:
    "Report a background command started with run_background: whether it still runs, its exit code once finished, and the end of its output so far. You also get a completion notice when it ends; poll to check on it meanwhile.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: backgroundAvailable,
  input: z.object({
    commandId: z.string().min(1).describe("The id run_background returned"),
  }),
  handler: async (input, { services, sessionId }) =>
    asTool(async () => describe(await services.backgrounds.poll(sessionId, input.commandId))),
});

/** `background_stop` (#86): kill a command's whole process tree. */
export const backgroundStop = defineTool({
  name: "background_stop",
  description:
    "Stop a background command started with run_background, killing its whole process tree (everything it started, orphans included). Returns its final state; a stopped command sends no completion notice.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  isAvailable: backgroundAvailable,
  input: z.object({
    commandId: z.string().min(1).describe("The id run_background returned"),
  }),
  handler: async (input, { services, sessionId }) =>
    asTool(async () =>
      describe(await services.backgrounds.stopCommand(sessionId, input.commandId)),
    ),
});
