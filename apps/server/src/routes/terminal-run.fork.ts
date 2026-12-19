import { TerminalRunCheckRequest, type TerminalRunCheckResponse } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { notFound } from "../services/errors";
import { checkTerminalRun } from "../services/sessions/terminal-run-guard.fork";
import { jsonBody } from "./validate";

/**
 * `/api/sessions/:id/terminal/check`: the policy decision before a chat code block is typed
 * into the bottom terminal. It only reads; the terminal itself is sent through the existing
 * `/ws/pty` channel, so this adds no way to run anything.
 */
export function terminalRunRoutes(s: Pick<AppServices, "sessionRepo" | "paths">) {
  return new Hono().post("/:id/terminal/check", jsonBody(TerminalRunCheckRequest), (c) => {
    const found = s.sessionRepo.find(c.req.param("id"));
    if (!found) throw notFound("No such session", "session_not_found");
    const body: TerminalRunCheckResponse = checkTerminalRun(
      found.session,
      c.req.valid("json").command,
      s.paths.home,
    );
    return c.json(body);
  });
}
