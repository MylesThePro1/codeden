import { z } from "zod";
import { ProviderId } from "./common";

/**
 * A user-registered ACP agent: any agent CLI that serves the Agent Client Protocol on stdio.
 * CodeDen drives it through its generic ACP client, so one setting covers every ACP-speaking
 * agent (Gemini CLI, Grok, Kiro, Pi, Muse Code, fx, ...) without a dedicated adapter.
 *
 * Only the command line is stored here. Values of the environment variables an agent needs
 * live in the OS keychain under `acp.<agent id>.<ENV_NAME>` (see {@link acpSecretKey}), never
 * in settings, logs or transcripts: `envKeys` holds their names alone.
 */
export const AcpAgentSetting = z.object({
  /** The provider id it appears under (`ProviderId`: a lowercase slug, unique among agents). */
  id: ProviderId.refine((id) => id !== "auto", {
    message: '"auto" is reserved for automatic provider choice',
  }),
  /** Shown wherever the provider is named, e.g. "Gemini CLI". */
  label: z.string().trim().min(1).max(60),
  /** The executable to run, on PATH or a path. */
  command: z.string().trim().min(1).max(500),
  /** Arguments that start its ACP server on stdio, e.g. `["--experimental-acp"]`. */
  args: z.array(z.string().max(1000)).max(100).default([]),
  /**
   * Names of the environment variables the agent reads its credentials from. Their values
   * come from the keychain when a session starts; the agent process gets them in its
   * environment, and nothing ever writes them down.
   */
  envKeys: z
    .array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/))
    .max(50)
    .default([])
    .refine((list) => new Set(list).size === list.length, {
      message: "Environment variable names must be unique",
    })
    .refine((list) => list.every((name) => !/^CODEDEN_/i.test(name)), {
      message: "CodeDen's own variables cannot be set for an agent",
    }),
});
export type AcpAgentSetting = z.infer<typeof AcpAgentSetting>;

/** Registered ACP agents: ids are unique, and there are never very many. */
export const AcpAgentSettings = z
  .array(AcpAgentSetting)
  .max(50)
  .refine((list) => new Set(list.map((a) => a.id)).size === list.length, {
    message: "ACP agent ids must be unique",
  });
export type AcpAgentSettings = z.infer<typeof AcpAgentSettings>;

/**
 * A keychain entry for one ACP agent's environment variable: its value is a secret the agent
 * needs, kept beside the built-in secrets and never returned to a client.
 */
export const AcpSecretKey = z
  .string()
  .regex(
    /^acp\.[a-z][a-z0-9-]{0,39}\.[A-Z][A-Z0-9_]{0,63}$/,
    "An ACP secret key is acp.<agent id>.<ENV_NAME>",
  );
export type AcpSecretKey = z.infer<typeof AcpSecretKey>;

/** The keychain key of `env` for the ACP agent `agentId`. */
export function acpSecretKey(agentId: string, env: string): AcpSecretKey {
  return `acp.${agentId}.${env}` as AcpSecretKey;
}

/** The agent and environment variable a keychain key names, when it is an ACP one. */
export function parseAcpSecretKey(key: string): { agentId: string; env: string } | undefined {
  const parsed = AcpSecretKey.safeParse(key);
  if (!parsed.success) return undefined;
  const [, agentId, env] = key.split(".");
  return agentId && env ? { agentId, env } : undefined;
}
