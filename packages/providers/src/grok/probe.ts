import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAgent } from "../acp/process";
import type { AcpInitializeResult } from "../acp/protocol";
import { AcpRpcError, METHOD_NOT_FOUND } from "../acp/rpc";
import type { ResolvedCommand } from "../util/exec";

/** Grok Build's ACP server: JSON-RPC over stdin/stdout (docs.x.ai/build/cli/headless-scripting). */
export const GROK_ACP_ARGS = ["agent", "stdio"] as const;

/** What a short-lived `grok agent stdio` showed. */
export interface GrokProbe {
  /** The CLI answered `initialize` with ACP version 1. */
  acp: boolean;
  /** What it reported in `initialize` (its capabilities). */
  info?: AcpInitializeResult;
}

/** A folder of CodeDen's own to run the probe in, so it never touches a project. */
function scratchDir(): string {
  const dir = path.join(tmpdir(), "codeden-grok-probe");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // The probe still runs, in the runner's own folder.
  }
  return dir;
}

/**
 * Start `grok agent stdio` once and check it answers `initialize` with ACP version 1. Only the
 * handshake runs: no `authenticate`, no session, so no model is called and no sign-in starts.
 * Never throws.
 */
export async function probeGrok(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number } = {},
): Promise<GrokProbe> {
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
        args: GROK_ACP_ARGS,
        label: "Grok Build",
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
