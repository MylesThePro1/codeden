import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAgent } from "../acp/process";
import type { AcpInitializeResult } from "../acp/protocol";
import { AcpRpcError, METHOD_NOT_FOUND } from "../acp/rpc";
import type { ResolvedCommand } from "../util/exec";

/**
 * The arguments that start Kiro CLI's ACP server on the V3 harness, which CodeDen's ACP client
 * speaks (standard permission options, `model` and `effortLevel` config options). Kiro's own
 * migration guide recommends naming the harness explicitly.
 */
export const KIRO_ACP_ARGS = ["acp", "--agent-engine=v3"] as const;

/** What a short-lived `kiro-cli acp` showed. */
export interface KiroProbe {
  /** The CLI answered `initialize` with ACP version 1. */
  acp: boolean;
  /** What it reported in `initialize` (its capabilities). */
  info?: AcpInitializeResult;
}

/** A folder of CodeDen's own to run the probe in, so it never touches a project. */
function scratchDir(): string {
  const dir = path.join(tmpdir(), "codeden-kiro-probe");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // The probe still runs, in the runner's own folder.
  }
  return dir;
}

/**
 * Start `kiro-cli acp` once and check it answers `initialize` with ACP version 1. Only the
 * handshake runs: opening a session would load the user's agents, hooks and MCP servers.
 * Never throws.
 */
export async function probeKiro(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number } = {},
): Promise<KiroProbe> {
  try {
    const started = await startAgent(
      exe,
      {
        onNotification: () => {},
        onRequest: async () => {
          throw new AcpRpcError(METHOD_NOT_FOUND, "not supported");
        },
        onExit: () => {},
      },
      {
        args: KIRO_ACP_ARGS,
        label: "Kiro CLI",
        cwd: scratchDir(),
        timeoutMs: opts.timeoutMs ?? 20_000,
      },
    );
    await started.rpc.close();
    return { acp: true, info: started.info };
  } catch {
    // A third-party process may print sensitive data. Never surface its output in setup.
    return { acp: false };
  }
}
