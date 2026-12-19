import { describe, expect, it } from "vitest";
import { classifyAcpError } from "../src/acp/errors";
import { classifyResult } from "../src/claude/errors";
import { type ApprovalDeps, handlePermission } from "../src/opencode/approvals";
import { type OpenCodeClient, OpenCodeHttpError } from "../src/opencode/client";
import { OpenCodeModelChoice, openOrResume } from "../src/opencode/session-open";

// The shared-database contention messages (#16), as each provider surfaces them.
const BUSY_TEXT = "Failed to execute statement (cause: database is locked)";

describe("busy-database classification outside OpenCode", () => {
  it("reads as transient for ACP agents, so the turn is retried not failed", () => {
    expect(classifyAcpError(new Error(BUSY_TEXT))).toBe("transient");
    expect(classifyAcpError(new Error("Storage is in use by another process"))).toBe("transient");
    expect(classifyAcpError(new Error("something entirely different"))).toBe("fatal");
    // A bare statement error is still the agent's database: prefer continuing the session
    // over ending it, since the real code is surfaced when the driver reports one.
    expect(classifyAcpError(new Error("Failed to execute statement"))).toBe("transient");
  });

  it("reads as transient for Claude Code results", () => {
    expect(classifyResult({ result: BUSY_TEXT }, {})).toBe("transient");
    expect(classifyResult({ result: "totally broken" }, {})).toBe("fatal");
  });
});

describe("OpenCode steps PR #57 does not cover", () => {
  it("retries creating a session when the shared database refused it", async () => {
    let creates = 0;
    const client = {
      get: async (path: string) => {
        if (path === "/api/model/default") return { data: null };
        throw new Error(`unexpected GET ${path}`);
      },
      post: async (path: string) => {
        if (path === "/api/session") {
          creates += 1;
          if (creates === 1) throw new OpenCodeHttpError(500, BUSY_TEXT);
          return { data: { id: "oc-1" } };
        }
        throw new Error(`unexpected POST ${path}`);
      },
      patch: async () => ({}),
      request: async () => ({}),
    } as unknown as OpenCodeClient;

    const adopted: string[] = [];
    const opened = await openOrResume({
      client,
      resumeId: undefined,
      directory: "/work",
      models: new OpenCodeModelChoice(undefined, undefined),
      systemPrompt: undefined,
      adopt: (id) => adopted.push(id),
    });

    expect(opened.id).toBe("oc-1");
    expect(creates).toBe(2);
    expect(adopted).toEqual(["oc-1"]);
  });

  it("retries a permission reply the busy database refused, instead of losing it", async () => {
    let posts = 0;
    const bodies: unknown[] = [];
    const client = {
      post: async (_path: string, body?: unknown) => {
        posts += 1;
        bodies.push(body);
        if (posts === 1) throw new Error(BUSY_TEXT);
        return {};
      },
    } as unknown as OpenCodeClient;
    const deps = {
      client: () => client,
      broker: {},
      policy: { decide: () => ({ kind: "allow" }) },
      mapper: { tool: () => undefined, noteDiffs: () => {} },
      cwd: "/work",
    } as unknown as ApprovalDeps;

    await handlePermission(
      { id: "perm-1", sessionID: "oc-1", action: "shell", resources: ["ls"] },
      deps,
    );

    expect(posts).toBe(2);
    expect(bodies[1]).toEqual({ decision: "once" });
  });
});
