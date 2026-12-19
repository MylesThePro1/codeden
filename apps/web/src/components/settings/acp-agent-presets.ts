import type { AcpAgentSetting } from "@codeden/contracts";

/** A known ACP agent's registration, offered as a one-click preset in the add form. */
export interface AcpAgentPreset {
  /** Shown on the preset row. */
  name: string;
  /** What the form is filled with; `envKeys` are names only, never values. */
  agent: Pick<AcpAgentSetting, "id" | "label" | "command" | "args">;
}

/**
 * Agent CLIs known to serve ACP on stdio, with the arguments that start it. A preset only
 * fills the form: the user still saves it, and the generic ACP client negotiates everything
 * else with the agent (nothing is promised here that the handshake doesn't report).
 */
export const ACP_AGENT_PRESETS: readonly AcpAgentPreset[] = [
  {
    name: "Gemini CLI",
    agent: { id: "gemini", label: "Gemini CLI", command: "gemini", args: ["--acp"] },
  },
];
