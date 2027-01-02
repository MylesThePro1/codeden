import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { McpServerConfig } from "@codeden/contracts";

/**
 * The status key the gate reports through `ctx.ui.setStatus` once it is loaded: CodeDen treats a
 * session without it as ungated and refuses to run it.
 */
export const GATE_STATUS_KEY = "codeden-gate";

/** The environment variable holding the path of the session's MCP config (never its content). */
export const MCP_CONFIG_ENV = "CODEDEN_PI_MCP_CONFIG";

/**
 * Source of the extension CodeDen loads into every Pi session (`pi --extension <path>`). It does
 * the two things Pi keeps for extensions only:
 *
 * - **Approvals.** Pi has no permission system of its own, so every tool call is sent to CodeDen
 *   as an `extension_ui_request` (an `input` dialog carrying the call as JSON) and decided by the
 *   session's policy (§11.2). Anything but an explicit allow blocks the call, so a missing or
 *   failed CodeDen on the other end can never let a call through.
 * - **CodeDen's MCP servers**, registered for this session. They are read from the private config
 *   file named by `CODEDEN_PI_MCP_CONFIG`, so no token is ever written into this file.
 *
 * The file itself holds no secret: the MCP bearer token stays in the private config it reads.
 */
export function gateExtensionSource(): string {
  return `// Written by CodeDen: the tool approval gate and CodeDen's MCP servers for one session.
import { readFileSync } from "node:fs";

const GATE_KEY = ${JSON.stringify(GATE_STATUS_KEY)};
const CONFIG_ENV = ${JSON.stringify(MCP_CONFIG_ENV)};

export default function codeden(pi) {
  let configError;
  const configPath = process.env[CONFIG_ENV];
  if (configPath) {
    try {
      const servers = JSON.parse(readFileSync(configPath, "utf8")).servers ?? [];
      for (const server of servers) pi.registerMcpServer(server.name, server.config);
    } catch (error) {
      configError = error instanceof Error ? error.message : String(error);
    }
  }

  pi.on("session_start", (_event, ctx) => {
    // Loaded and gating: CodeDen waits for this before it lets the session run.
    ctx.ui.setStatus(GATE_KEY, "ready");
    if (configError) ctx.ui.notify(\`CodeDen's MCP servers could not be loaded: \${configError}\`, "warning");
  });

  pi.on("tool_call", async (event, ctx) => {
    const request = {
      version: 1,
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      input: event.input ?? {},
      cwd: ctx.cwd,
    };
    // Fail-safe: an answer that is missing, unreadable or not an allow blocks the call.
    let decision = "deny";
    let reason = "CodeDen did not answer the approval request";
    try {
      const answer = await ctx.ui.input(JSON.stringify(request), GATE_KEY);
      const parsed = JSON.parse(answer ?? "");
      if (parsed && typeof parsed.decision === "string") {
        decision = parsed.decision;
        if (typeof parsed.reason === "string" && parsed.reason) reason = parsed.reason;
      }
    } catch {
      // Keep the denial.
    }
    if (decision === "allow_once" || decision === "allow_session") return undefined;
    return { block: true, reason };
  });
}
`;
}

/**
 * The session's MCP servers as `pi.registerMcpServer` entries: Pi's own `mcpServers` shape, with
 * `direct` exposure so its tools are declared to the model (CodeDen's tools must be callable
 * without the codemode tool).
 */
export function piMcpServers(
  servers: readonly McpServerConfig[],
): Array<{ name: string; config: Record<string, unknown> }> {
  return servers.map((server) => ({
    name: server.name,
    config:
      server.transport === "http"
        ? {
            url: server.url,
            ...(server.headers && Object.keys(server.headers).length
              ? { headers: { ...server.headers } }
              : {}),
            ...(server.toolTimeoutSec ? { timeout: server.toolTimeoutSec } : {}),
            exposure: "direct",
          }
        : {
            command: server.command,
            args: [...server.args],
            ...(server.env && Object.keys(server.env).length ? { env: { ...server.env } } : {}),
            exposure: "direct",
          },
  }));
}

/** Write the gate extension into `dir` and return its path. */
export function writeGateExtension(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "codeden-gate.js");
  writeFileSync(file, gateExtensionSource(), { mode: 0o600 });
  return file;
}

/** The approval request the gate sends, as CodeDen reads it back. */
export interface PiApprovalRequest {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  cwd?: string;
}

/** CodeDen's answer to the gate. */
export interface PiApprovalAnswer {
  decision: "allow_once" | "allow_session" | "deny";
  reason?: string;
}

/** Parse the gate's request. Returns undefined for anything that is not one. */
export function parseApprovalRequest(title: string | undefined): PiApprovalRequest | undefined {
  if (!title) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(title);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const value = parsed as Record<string, unknown>;
  if (typeof value.toolName !== "string") return undefined;
  const input = value.input;
  return {
    toolCallId: typeof value.toolCallId === "string" ? value.toolCallId : "",
    toolName: value.toolName,
    input:
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {},
    ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
  };
}
