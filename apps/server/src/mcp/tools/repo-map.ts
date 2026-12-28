import { WorkspaceFsError } from "@codeden/providers";
import { z } from "zod";
import { runnerErrorCode, runnerForSession } from "../../services/runner-port";
import { buildRepoMapFromSource, REPO_MAP_CAPS } from "../../services/sessions/repo-map";
import { defineTool, ToolError } from "../define";

const MAX_CHARS_LIMIT = 50_000;

/** `repo_map` (#589): a bounded, on-demand map of a workspace subtree over the runner file rail. */
export const repoMap = defineTool({
  name: "repo_map",
  description:
    "Return a bounded map of a workspace subtree: each source file with its top-level symbols. Use it to find where code lives before reading files. Skips generated folders (node_modules, dist, build, target, vendor, …) and large files. The map is an index, not the code; read a file before you rely on its details.",
  roles: ["agent", "pm"],
  scope: "session",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  input: z.object({
    path: z
      .string()
      .max(4096)
      .optional()
      .describe("Subtree to map, relative to the workspace root (default: the whole workspace)"),
    maxChars: z
      .int()
      .min(1)
      .max(MAX_CHARS_LIMIT)
      .optional()
      .describe(
        `Character budget for the map (default ${REPO_MAP_CAPS.maxChars}, max ${MAX_CHARS_LIMIT})`,
      ),
    mode: z
      .enum(["outline", "ranked"])
      .optional()
      .describe(
        'Map ordering mode: "outline" (default, deterministic sorted order) or "ranked" (centrality + recency before truncation)',
      ),
  }),
  handler: async ({ path, maxChars, mode }, { services, sessionId }) => {
    const session = services.sessionRepo.get(sessionId);
    const runner = runnerForSession(
      { runner: services.runner, runners: services.runners },
      sessionId,
    );
    const ws = services.workspaceFs(session);
    if (ws.remote && !runner.isConnected()) {
      throw new ToolError(
        "This session's files are on its runner, which is not connected, so a repo map cannot be built. Try again when the runner is connected.",
      );
    }

    const subtree =
      path
        ?.trim()
        .replaceAll("\\", "/")
        .replace(/^\.\/+/, "")
        .replace(/\/+$/, "") || undefined;
    const normalized = subtree === "." ? undefined : subtree;

    try {
      const result = await buildRepoMapFromSource(ws, { subtree: normalized, maxChars, mode });
      if (!result.text && !result.truncated && normalized) {
        // A file path lists as empty (the lister walks directories); map that single file.
        // A missing path is an honest error, not an empty map.
        const info = await ws.stat(normalized);
        if (!info.exists) {
          throw new ToolError(`"${normalized}" does not exist in this workspace.`);
        }
        if (info.kind === "file") {
          const single = await buildRepoMapFromSource(
            {
              list: async () => ({
                entries: [{ path: normalized, kind: "file" as const, sizeBytes: info.sizeBytes }],
                truncated: false,
              }),
              readFile: (p, max) => ws.readFile(p, max),
            },
            { maxChars, mode },
          );
          if (single.text || single.truncated) return single;
          return { ...single, note: `No top-level symbols found in "${normalized}".` };
        }
      }
      if (!result.text && !result.truncated) {
        // An empty map is only honest when the subtree really has no source files.
        // A missing subtree or an unreadable root surfaces as an error from the file rail.
        return {
          ...result,
          note: normalized
            ? `No source files found under "${normalized}".`
            : "No source files found in this workspace.",
        };
      }
      return result;
    } catch (error) {
      const code = runnerErrorCode(error);
      if (code === "runner_unavailable" || code === "draining") {
        throw new ToolError(
          "This session's runner cannot serve files right now, so a repo map cannot be built. Try again when the runner is connected.",
        );
      }
      if (code === "unsupported" || code === "unknown_command") {
        throw new ToolError(
          "This session's runner cannot serve files (it does not support workspace file listing), so a repo map cannot be built.",
        );
      }
      if (error instanceof ToolError) throw error;
      if (error instanceof WorkspaceFsError) {
        throw new ToolError(`Could not build the repo map: ${error.message}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError(`Could not build the repo map: ${message}`);
    }
  },
});
