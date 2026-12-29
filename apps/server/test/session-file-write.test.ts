import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@codeden/contracts";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionFileRoutes } from "../src/routes/session-files";
import { errorResponse } from "../src/routes/validate";
import type { AppServices } from "../src/services/container";
import { ServiceError } from "../src/services/errors";
import { LocalWorkspaceFs } from "../src/services/workspace-fs/local";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let root: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-file-write-"));
  root = join(dir, "wt");
  mkdirSync(root);
});

afterEach(() => removeTree(dir));

/** The routes over a real `LocalWorkspaceFs` on `root`, for a session the test shapes. */
function app(session: Partial<Session> = {}) {
  const services = {
    sessionRepo: {
      get: (id: string) => {
        if (id !== "s1") throw new ServiceError(404, "session_not_found", `No session ${id}`);
        return { ...sampleSession, id, cwd: root, ...session };
      },
    },
    projects: { get: () => ({ archivedAt: null }) },
    workspaceFs: (one: Session) => new LocalWorkspaceFs(one.cwd, join(dir, "home")),
  } as unknown as AppServices;
  const routes = new Hono()
    .onError((e, c) => errorResponse(e, c))
    .route("/", sessionFileRoutes(services));
  return async (method: string, path: string, body?: unknown) => {
    const res = await routes.request(`http://x${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { "content-type": "application/json" },
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
}

describe("PUT /api/sessions/:id/files/content", () => {
  it("writes UTF-8 through the workspace and answers with the saved path and size", async () => {
    writeFileSync(join(root, "notes.md"), "one\n");
    const put = await app()("PUT", "/s1/files/content", { path: "notes.md", content: "two\n" });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ path: "notes.md", sizeBytes: 4 });
    expect(readFileSync(join(root, "notes.md"), "utf8")).toBe("two\n");
  });

  it("refuses an archived session and a session of an archived project", async () => {
    writeFileSync(join(root, "a.txt"), "a\n");
    const archived = await app({ archivedAt: "2026-12-30T10:00:00.000Z" })(
      "PUT",
      "/s1/files/content",
      {
        path: "a.txt",
        content: "x",
      },
    );
    expect(archived).toMatchObject({
      status: 409,
      body: { error: { code: "session_archived" } },
    });
    const services = {
      sessionRepo: {
        get: () => ({ ...sampleSession, cwd: root, projectId: "p1" }),
      },
      projects: { get: () => ({ archivedAt: "2026-12-30T10:00:00.000Z" }) },
      workspaceFs: () => new LocalWorkspaceFs(root, join(dir, "home")),
    } as unknown as AppServices;
    const routes = new Hono()
      .onError((e, c) => errorResponse(e, c))
      .route("/", sessionFileRoutes(services));
    const res = await routes.request("http://x/s1/files/content", {
      method: "PUT",
      body: JSON.stringify({ path: "a.txt", content: "x" }),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "project_archived" } });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("a\n");
  });

  it("refuses a binary file and keeps it unchanged", async () => {
    writeFileSync(join(root, "bin.dat"), Buffer.from([0x01, 0x00, 0x02]));
    const put = await app()("PUT", "/s1/files/content", { path: "bin.dat", content: "text" });
    expect(put).toMatchObject({ status: 415, body: { error: { code: "binary_file" } } });
    expect(readFileSync(join(root, "bin.dat"))).toEqual(Buffer.from([0x01, 0x00, 0x02]));
  });

  it("refuses a file whose read was truncated (over 1 MB)", async () => {
    writeFileSync(join(root, "big.txt"), "x".repeat(1024 * 1024 + 1));
    const put = await app()("PUT", "/s1/files/content", { path: "big.txt", content: "small" });
    expect(put).toMatchObject({ status: 413, body: { error: { code: "file_too_large" } } });
    expect(readFileSync(join(root, "big.txt"), "utf8")).toHaveLength(1024 * 1024 + 1);
  });

  it("carries the workspace guards: .git, escapes and missing files are refused", async () => {
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "config"), "[core]");
    const blocked = await app()("PUT", "/s1/files/content", {
      path: ".git/config",
      content: "x",
    });
    expect(blocked).toMatchObject({ status: 403, body: { error: { code: "protected_path" } } });
    expect(readFileSync(join(root, ".git", "config"), "utf8")).toBe("[core]");

    const escaping = await app()("PUT", "/s1/files/content", {
      path: "../outside.txt",
      content: "x",
    });
    expect(escaping).toMatchObject({
      status: 403,
      body: { error: { code: "path_outside_root" } },
    });
    expect(existsSync(join(root, "outside.txt"))).toBe(false);

    const missing = await app()("PUT", "/s1/files/content", { path: "nope.txt", content: "x" });
    expect(missing).toMatchObject({ status: 404, body: { error: { code: "file_not_found" } } });
  });

  it("validates the body and an unknown session", async () => {
    const bad = await app()("PUT", "/s1/files/content", { content: "no path" });
    expect(bad).toMatchObject({ status: 400, body: { error: { code: "bad_request" } } });
    const noSession = await app()("PUT", "/s2/files/content", { path: "a.txt", content: "x" });
    expect(noSession).toMatchObject({
      status: 404,
      body: { error: { code: "session_not_found" } },
    });
  });
});
