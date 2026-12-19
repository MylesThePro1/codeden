import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A stdio server as the lazy host spawns it (resolved command, args, env and folder). */
export interface CachedServerSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

/** Most bytes of one cached tool listing kept on disk; larger listings are never cached. */
const MAX_CACHE_BYTES = 4 * 1024 * 1024;

/**
 * Tool listings of stdio MCP servers, cached on disk by the server they were listed from
 * (`<home>/runner/mcp-tools/<hash>.json`, #92). The lazy host answers `tools/list` from the
 * cache without starting the server, so a session pays no process for a server it never calls;
 * the MCP Test action (an explicit load) and every real start refresh the listing.
 *
 * Scope and staleness: the hash covers this runner's scope (its runner id, so another runner's
 * listing is never served here even on a shared home), the resolved command, arguments,
 * environment and working folder — changing any of those is a different key (a miss), and a
 * Test re-warm overwrites the same key's listing. Listings persist across restarts by design;
 * a server whose tools change without its spec changing keeps its old listing until its next
 * start or Test refreshes it.
 */
export class McpToolCache {
  private readonly dir: string;

  constructor(
    home: string,
    private readonly scope = "",
  ) {
    this.dir = join(home, "runner", "mcp-tools");
  }

  /** The cached tool definitions for a server, or undefined when none was ever listed. */
  read(spec: CachedServerSpec): unknown[] | undefined {
    try {
      const parsed = JSON.parse(readFileSync(this.file(spec), "utf8")) as { tools?: unknown };
      return Array.isArray(parsed.tools) ? parsed.tools : undefined;
    } catch {
      return undefined;
    }
  }

  /** Cache a server's tool definitions. Oversized listings are skipped, never truncated. */
  save(spec: CachedServerSpec, tools: readonly unknown[]): void {
    try {
      const body = JSON.stringify({ tools });
      if (Buffer.byteLength(body, "utf8") > MAX_CACHE_BYTES) return;
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.file(spec), body);
    } catch {
      // A cache that can't be written only loses the laziness, never the session.
    }
  }

  private file(spec: CachedServerSpec): string {
    const hash = createHash("sha256")
      .update(
        JSON.stringify({
          scope: this.scope,
          command: spec.command,
          args: spec.args,
          env: spec.env,
          cwd: spec.cwd,
        }),
      )
      .digest("hex");
    return join(this.dir, `${hash}.json`);
  }
}
