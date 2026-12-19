import type { ResolvedCommand } from "../util/exec";
import { resolveExecutable } from "../util/exec";
import { startAgent } from "./process";
import { ACP_PROTOCOL_VERSION, type AcpInitializeResult } from "./protocol";
import { AcpRpcError } from "./rpc";

/** Why a registered ACP agent could not be reached, kept apart so the UI can name it. */
export interface AcpProbeFailure {
  code: "not_installed" | "crashed" | "protocol_mismatch" | "timeout";
  message: string;
}

export interface AcpProbeResult {
  /** The executable the command resolved to, when it was found. */
  executable?: ResolvedCommand;
  /** What the agent answered in `initialize`, when the handshake completed. */
  info?: AcpInitializeResult;
  error?: AcpProbeFailure;
}

export interface ProbeAcpAgentOptions {
  /** The executable to run, on PATH or a path. */
  command: string;
  args: readonly string[];
  /** Shown in errors: "Gemini CLI". */
  label: string;
  /** Extra env vars (an agent's keychain values), merged over the runner's environment. */
  env?: Record<string, string>;
  /** Bounded handshake time. Default 15 s: a cold CLI may take a while. */
  timeoutMs?: number;
  /** Working directory for the probe. Default the runner's own. */
  cwd?: string;
}

/**
 * Reach an ACP agent without a CodeDen session: spawn its command and run the ACP
 * `initialize` handshake, with a bounded timeout, then stop it. Distinguishes a command that
 * isn't installed from one that crashes, one that speaks another ACP version, and one that
 * doesn't answer in time. Never throws.
 */
export async function probeAcpAgent(opts: ProbeAcpAgentOptions): Promise<AcpProbeResult> {
  const executable = resolveExecutable(opts.command);
  if (!executable) {
    return {
      error: {
        code: "not_installed",
        message: `${opts.label} is not installed: no \`${opts.command}\` was found on PATH.`,
      },
    };
  }
  const timeoutMs = opts.timeoutMs ?? 15_000;
  try {
    const { rpc, info } = await startAgent(
      executable,
      { onNotification: () => {}, onRequest: async (m) => refuse(m.method), onExit: () => {} },
      {
        args: opts.args,
        label: opts.label,
        timeoutMs,
        ...(opts.env ? { env: opts.env } : {}),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      },
    );
    await rpc.close();
    if (info.protocolVersion !== ACP_PROTOCOL_VERSION) {
      return {
        executable,
        error: {
          code: "protocol_mismatch",
          message:
            info.protocolVersion === undefined
              ? `${opts.label} did not answer the ACP handshake with a protocol version; it may not speak ACP (check its args).`
              : `${opts.label} speaks ACP version ${info.protocolVersion}; CodeDen speaks version ${ACP_PROTOCOL_VERSION}.`,
        },
      };
    }
    return { executable, info };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/speaks ACP version/.test(message)) {
      return { executable, error: { code: "protocol_mismatch", message } };
    }
    if (/did not answer within/.test(message)) {
      return {
        executable,
        error: {
          code: "timeout",
          message: `${opts.label} did not answer the ACP handshake within ${Math.round(
            timeoutMs / 1000,
          )}s. It may be waiting for a login, or not be an ACP agent (check its args).`,
        },
      };
    }
    const detail =
      error instanceof AcpRpcError && error.data !== undefined ? ` ${textOf(error.data)}` : "";
    return {
      executable,
      error: {
        code: "crashed",
        message:
          `${opts.label} stopped before the ACP handshake finished: ${message}.${detail}`.trim(),
      },
    };
  }
}

/** Refuse a request a probe has no business answering (the agent treats it as unsupported). */
function refuse(method: string): never {
  throw new AcpRpcError(-32601, `CodeDen does not support ${method} during a probe`);
}

function textOf(data: unknown): string {
  try {
    return typeof data === "string" ? data : JSON.stringify(data);
  } catch {
    return "";
  }
}
