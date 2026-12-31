import { Hono } from "hono";
import { fetchAcpRegistry } from "../services/providers/acp-registry";

/**
 * `/api/acp-registry`: the official ACP Registry, normalized for this platform and cached
 * briefly. It only lists agents for the Add ACP agent form; it downloads and runs nothing.
 */
export function acpRegistryRoutes() {
  return new Hono().get("/", async (c) => c.json(await fetchAcpRegistry()));
}
