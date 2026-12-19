import type { GpuProbe, SystemUsage } from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import { GpuProbeService } from "../services/gpu";
import { SystemUsageSampler } from "../services/system-usage";
import { queryOf } from "./validate";

const gpuQuery = z.object({
  refresh: z.enum(["1", "true"]).optional(),
});

/**
 * `/api/system`: the load of this computer, for the System panel beside a session (§13), and
 * its graphics adapters (`/gpu`, bounded probes, cached for a minute; `refresh=1` re-probes).
 */
export function systemUsageRoutes(sampler = new SystemUsageSampler(), gpu = new GpuProbeService()) {
  return new Hono()
    .get("/usage", async (c) => {
      const body: SystemUsage = await sampler.sample();
      return c.json(body);
    })
    .get("/gpu", queryOf(gpuQuery), async (c) => {
      const q = c.req.valid("query");
      const body: GpuProbe = await gpu.probe({ refresh: q.refresh !== undefined });
      return c.json(body);
    });
}
