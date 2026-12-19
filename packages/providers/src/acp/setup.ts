import { findOption, modeIds, optionId } from "./config";
import type { AcpConfigOption, AcpMcpServer, AcpSessionSetup } from "./protocol";
import { type AcpRpc, AcpRpcError } from "./rpc";

/** An opened ACP session: its id, what the agent reported, and whether it was resumed. */
export interface OpenedSession {
  sessionId: string;
  setup: AcpSessionSetup;
  resumed: boolean;
  /** Why the old session could not be resumed (a new one was opened instead). */
  notice?: string;
}

/**
 * Resume the session `resumeId` when the agent can: `session/resume` (no history replay, the
 * form CodeDen wants) when it supports that, else `session/load` (history replayed as updates;
 * the caller drops it). When neither works, a new session in `cwd`. `additionalDirectories`
 * goes only to agents that advertise it.
 */
export async function openOrLoad(
  rpc: AcpRpc,
  opts: {
    cwd: string;
    mcpServers: AcpMcpServer[];
    additionalDirectories?: string[];
    resumeId?: string;
    canResume?: boolean;
    canLoad: boolean;
    label: string;
  },
): Promise<OpenedSession> {
  const base = {
    cwd: opts.cwd,
    mcpServers: opts.mcpServers,
    ...(opts.additionalDirectories?.length
      ? { additionalDirectories: opts.additionalDirectories }
      : {}),
  };
  let notice: string | undefined;
  if (opts.resumeId) {
    const attempts: { method: string; can: boolean }[] = [
      { method: "session/resume", can: opts.canResume === true },
      { method: "session/load", can: opts.canLoad },
    ];
    let failure: unknown;
    for (const { method, can } of attempts) {
      if (!can) continue;
      try {
        const setup = await rpc.request<AcpSessionSetup>(method, {
          ...base,
          sessionId: opts.resumeId,
        });
        return { sessionId: opts.resumeId, setup: setup ?? {}, resumed: true };
      } catch (error) {
        failure = error;
      }
    }
    const why = failure
      ? `: ${failure instanceof Error ? failure.message : String(failure)}`
      : " (the agent can't resume or load sessions)";
    notice = `Could not resume ${opts.label} session ${opts.resumeId}${why}; started a new one.`;
  }
  const setup = (await rpc.request<AcpSessionSetup>("session/new", base)) ?? {};
  if (typeof setup.sessionId !== "string" || !setup.sessionId) {
    throw new AcpRpcError(-32000, `${opts.label} returned no session id`);
  }
  return { sessionId: setup.sessionId, setup, resumed: false, ...(notice ? { notice } : {}) };
}

/** The mode a session reports: its modes, else its `mode` config option. */
export function currentMode(setup: AcpSessionSetup): string | undefined {
  const value = setup.modes?.currentModeId ?? findOption(setup.configOptions, "mode")?.currentValue;
  return typeof value === "string" && value ? value : undefined;
}

/**
 * Switch a session's mode through its `mode` config option, else `session/set_mode`. A mode the
 * agent doesn't list is skipped (undefined). Returns the setup with the agent's updated options.
 */
export async function setMode(
  rpc: AcpRpc,
  sessionId: string,
  setup: AcpSessionSetup,
  mode: string,
): Promise<AcpSessionSetup | undefined> {
  const available = modeIds(setup);
  if (available.length && !available.includes(mode)) return undefined;
  const set = await setOption(rpc, sessionId, setup, "mode", mode);
  if (set) return set;
  await rpc.request("session/set_mode", { sessionId, modeId: mode });
  return { ...setup, modes: { ...setup.modes, currentModeId: mode } };
}

/**
 * Switch a session's model through its `model` config option, else `session/set_model`.
 * Returns the setup with the agent's updated options.
 */
export async function setModel(
  rpc: AcpRpc,
  sessionId: string,
  setup: AcpSessionSetup,
  model: string,
): Promise<AcpSessionSetup> {
  const set = await setOption(rpc, sessionId, setup, "model", model);
  if (set) return set;
  await rpc.request("session/set_model", { sessionId, modelId: model });
  return setup;
}

/**
 * `session/set_config_option` on the option of `category`, when the session has one: the agent
 * answers with all its options, since one change can change others. Undefined without one.
 */
export async function setOption(
  rpc: AcpRpc,
  sessionId: string,
  setup: AcpSessionSetup,
  category: string,
  value: string,
): Promise<AcpSessionSetup | undefined> {
  const option = findOption(setup.configOptions, category);
  const id = option ? optionId(option) : undefined;
  if (!id) return undefined;
  const result = await rpc.request<{ configOptions?: unknown } | null>(
    "session/set_config_option",
    { sessionId, configId: id, value },
  );
  const options = result?.configOptions;
  return Array.isArray(options) ? { ...setup, configOptions: options as AcpConfigOption[] } : setup;
}
