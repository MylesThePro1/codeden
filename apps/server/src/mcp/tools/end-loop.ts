import { z } from "zod";
import { defineTool } from "../define";

/** `end_loop`: the agent ends its session's `/loop` itself. */
export const endLoop = defineTool({
  name: "end_loop",
  description: "End this session's repeating prompt (/loop) once nothing is left to repeat.",
  roles: ["agent"],
  scope: "session",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  alwaysLoad: true,
  input: z.object({}),
  handler: async (_input, { services, sessionId }) =>
    services.loops.end(sessionId, "the agent finished") ? "Loop ended." : "No loop is running.",
});
