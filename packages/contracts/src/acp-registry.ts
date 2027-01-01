import { z } from "zod";
import { ProviderId } from "./common";

/**
 * The official ACP Registry: a curated list of ACP-speaking agent CLIs, read through the
 * server so the browser never talks to the registry itself. CodeDen only lists entries and
 * pre-fills the Add ACP agent form with a command line; it never downloads or runs a
 * registry agent (the person installs the CLI and saves the form).
 */

/** The one registry address CodeDen reads, and the bounds on reading it. */
export const ACP_REGISTRY_LIMITS = {
  /** The registry document (https only). */
  url: "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
  /** How long the server waits for the registry document. */
  timeoutMs: 15_000,
  /** The largest registry document accepted, in bytes. */
  maxBytes: 1024 * 1024,
  /** Redirects the fetch may take; each one must stay on https. */
  maxRedirects: 5,
  /** How long a fetched registry is kept before the server reads it again. */
  cacheMs: 10 * 60_000,
  /** Entries kept from one document. */
  maxEntries: 500,
} as const;

/** How the agent is distributed: an npx/uvx package, or a binary built for one platform. */
export const AcpRegistryDistribution = z.enum(["npx", "uvx", "binary"]);
export type AcpRegistryDistribution = z.infer<typeof AcpRegistryDistribution>;

/** One registry entry, normalized to the command line the Add ACP agent form pre-fills. */
export const AcpRegistryEntry = z.object({
  /** The entry's id: a lowercase slug, usable as a provider id. */
  id: ProviderId,
  /** Shown as the provider's name, e.g. "Amp". */
  name: z.string().trim().min(1).max(100),
  version: z.string().trim().min(1).max(50),
  description: z.string().max(2000),
  license: z.string().max(100),
  /** Executable to run for this platform (`npx`, `uvx` or the platform binary's `cmd`). */
  command: z.string().trim().min(1).max(500),
  /** Arguments that start the agent's ACP server on stdio. */
  args: z.array(z.string().max(1000)).max(100),
  distribution: AcpRegistryDistribution,
});
export type AcpRegistryEntry = z.infer<typeof AcpRegistryEntry>;

/** `GET /api/acp-registry`: the normalized entries, plain fields (never HTML). */
export const AcpRegistryResponse = z.object({
  agents: z.array(AcpRegistryEntry),
});
export type AcpRegistryResponse = z.infer<typeof AcpRegistryResponse>;
