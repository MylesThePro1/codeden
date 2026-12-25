import type { DiagnosticsReport } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";

/**
 * `/api/diagnostics`: the read-only counts read-model. Session counts by provider, and
 * tool-call latency percentiles only over the calls that reported a duration, labelled with
 * their coverage. It reads the projections and changes nothing.
 */
export function diagnosticsRoutes(s: AppServices) {
  return new Hono().get("/", (c) => {
    const body: DiagnosticsReport = s.diagnostics.report();
    return c.json(body);
  });
}
