import type { Session } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as rows from "../src/db/rows";
import { branchesOf, type SessionLink, sessionOfPr } from "../src/services/github/session-links";
import { createFactoryEnv } from "./support/factory-env";
import { createGithubEnv } from "./support/github-env";

const closers: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) await close();
});

describe("reads on hot paths", () => {
  it("the factory status loads the project's items once", async () => {
    const env = createFactoryEnv();
    closers.push(() => env.close());
    const reads = (env.factory as unknown as { data: { reads: { load: () => unknown } } }).data
      .reads;
    const load = vi.spyOn(reads, "load");
    await env.factory.status(env.project.id);
    expect(load).toHaveBeenCalledTimes(1);
    // Nothing is kept between requests.
    await env.factory.status(env.project.id);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("a GitHub poll decodes no whole session", async () => {
    const env = createGithubEnv();
    closers.push(() => env.close());
    env.gh.addPr("codeden/task-1", { body: "One" });
    env.gh.addPr("codeden/task-2", { body: "Two" });
    const whole = vi.spyOn(env.service.data, "projectSessions");
    const decode = vi.spyOn(rows, "rowToSession");
    await env.service.sync.syncNow("p-gh");
    await env.service.sync.syncNow("p-gh");
    expect(env.service.data.prs("p-gh")).toHaveLength(2);
    expect(whole).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it("links a PR to the newest session on its branch or number", () => {
    const link = (id: string, over: Partial<SessionLink>): SessionLink => ({
      id,
      status: "idle",
      branch: null,
      pr: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      ...over,
    });
    const links = [
      link("old", { branch: "b" }),
      link("new", { pr: { number: 7 } as Session["pr"], createdAt: "2026-01-02T00:00:00.000Z" }),
      link("other", { branch: "c", createdAt: "2026-01-03T00:00:00.000Z" }),
    ];
    expect(sessionOfPr(links, "b", 7)).toBe("new");
    expect(sessionOfPr(links, "b", 8)).toBe("old");
    expect(sessionOfPr(links, "x", 8)).toBeNull();
    expect(branchesOf(links)).toEqual(new Set(["b", "c"]));
  });
});
