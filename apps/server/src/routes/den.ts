import { DenResumeRequest, DenStopRequest } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody } from "./validate";

/**
 * `/api/den` (§13): every factory project's work today, in one answer (`DenSnapshot`), and the
 * Den's stop and start of all of them, or of the one it shows.
 */
export function denRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) => c.json(s.den.snapshot()))
    .post("/stop", jsonBody(DenStopRequest), async (c) => {
      const { mode, projectId } = c.req.valid("json");
      return c.json(await s.denSwitches.stop(mode, projectId));
    })
    .post("/resume", jsonBody(DenResumeRequest), async (c) =>
      c.json(await s.denSwitches.resume(c.req.valid("json").projectId)),
    );
}
