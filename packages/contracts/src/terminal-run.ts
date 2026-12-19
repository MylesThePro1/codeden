import { z } from "zod";

/**
 * `POST /api/sessions/:id/terminal/check`: may a code block from the chat run in the bottom
 * terminal? The same classifier and read-only allowlist that judge an agent's shell commands
 * judge it, so a block never runs with less approval than the command would get from the agent.
 */
export const TerminalRunCheckRequest = z.object({
  /** The exact text that would be typed into the terminal (without the final Enter). */
  command: z.string().min(1).max(100_000),
});
export type TerminalRunCheckRequest = z.infer<typeof TerminalRunCheckRequest>;

export const TerminalRunCheckResponse = z.object({
  /**
   * `allow`: run it as typed; `ask`: the classifier found a risk, so the person confirms with
   * `reason` shown; `deny`: a read-only session (or its allowlist) refuses it.
   */
  decision: z.enum(["allow", "ask", "deny"]),
  /** The classifier's or the read-only allowlist's reason. Always set for `ask` and `deny`. */
  reason: z.string().optional(),
});
export type TerminalRunCheckResponse = z.infer<typeof TerminalRunCheckResponse>;
