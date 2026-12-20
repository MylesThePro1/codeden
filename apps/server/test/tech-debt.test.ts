import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImportTechDebtResponse, TechDebtFinding, TechDebtView } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { Exec } from "../src/services/exec";
import { parseTechDebtChecklist } from "../src/services/tech-debt/parse";
import { FakeGithub } from "./support/fake-github";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);

function fakeExec(): Exec {
  return async (command, args) => {
    const ok = (stdout: string) => ({
      code: 0,
      stdout,
      stderr: "",
      notFound: false,
      timedOut: false,
      path: command,
    });
    if (command === "gh" && args[0] === "auth" && args[1] === "token") return ok("tok-1\n");
    if (command === "git") {
      const sub = args.slice(2).join(" ");
      if (sub === "rev-parse --show-toplevel") return ok(args[1] ?? "");
      if (sub === "remote get-url origin") return ok("https://github.com/acme/widgets.git\n");
      if (sub === "symbolic-ref --short HEAD") return ok("main\n");
      if (sub === "symbolic-ref --short refs/remotes/origin/HEAD") return ok("origin/main\n");
      if (sub === "rev-parse --verify --quiet refs/remotes/origin/HEAD") return ok("sha\n");
      if (sub.startsWith("ls-remote --symref origin HEAD"))
        return ok("ref: refs/heads/main\tHEAD\n");
    }
    return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
  };
}

describe("tech debt checklist parser", () => {
  it("parses severity lines into findings with paths and lines", () => {
    const body = [
      "- [ ] LOW: apps/server/src/a.ts:12 first problem",
      "- [x] MEDIUM: src/b.ts:3 second problem",
      "- [ ] LOW: src/c.ts no line given",
      "  - [ ] low:   apps/server/src/a.ts:12   first problem",
      "- [ ] a plain task",
      "- [ ] LOW:",
      "- [ ] LOW: src/d.ts:9",
    ].join("\r\n");
    const parsed = parseTechDebtChecklist(body);
    expect(parsed.findings).toHaveLength(3);
    expect(parsed.ignored).toBe(3);
    expect(parsed.findings[0]).toMatchObject({
      severity: "low",
      path: "apps/server/src/a.ts",
      line: 12,
      title: "first problem",
      checked: false,
      detail: "LOW: apps/server/src/a.ts:12 first problem",
    });
    expect(parsed.findings[1]).toMatchObject({ severity: "medium", checked: true, line: 3 });
    expect(parsed.findings[2]).toMatchObject({
      path: "src/c.ts",
      line: null,
      title: "no line given",
    });
  });

  it("keeps an id across a moved or ticked line, and changes it with the content", () => {
    const one = parseTechDebtChecklist("- [ ] LOW: x.ts:1 the thing").findings[0];
    const moved = parseTechDebtChecklist("- [x] LOW: x.ts:1 the thing").findings[0];
    const edited = parseTechDebtChecklist("- [ ] LOW: x.ts:1 another thing").findings[0];
    expect(moved?.externalId).toBe(one?.externalId);
    expect(edited?.externalId).not.toBe(one?.externalId);
  });
});

describe("tech debt view and import", () => {
  let server: RunningServer | undefined;
  let home: string;

  afterEach(async () => {
    await server?.close();
    if (home) await removeTree(home);
    server = undefined;
  });

  it("aggregates the GitHub signals and imports an issue checklist once", async () => {
    home = mkdtempSync(join(tmpdir(), "codeden-tech-debt-"));
    const folder = join(home, "work", "widgets");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "VISION.md"), "# Widgets\n\nA widget shop.\n");
    const gh = new FakeGithub();
    gh.addIssue({
      title: "Debt list",
      labels: ["tech-debt"],
      body: [
        "- [ ] LOW: apps/server/src/a.ts:12 first problem",
        "- [x] LOW: apps/server/src/b.ts:7 already fixed",
        "- [ ] a plain task",
      ].join("\n"),
      createdAt: "2020-01-01T00:00:00Z",
      updatedAt: "2020-01-01T00:00:00Z",
    });
    gh.addIssue({
      title: "Fresh bug",
      labels: ["bug"],
      createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });
    gh.addPr(
      "feature",
      { title: "Red one", updatedAt: "2020-01-01T00:00:00Z" },
      { checks: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] },
    );
    server = await startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      exec: fakeExec(),
      userHome: join(home, "user"),
      github: { fetch: gh.fetch, baseUrl: "https://api.github.test", sync: false },
    });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${server?.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: () => JSON.parse(text) as unknown };
    };
    const created = (
      await call("POST", "/projects", { source: { type: "local", path: folder } })
    ).json() as { project: { id: string } };
    const projectId = created.project.id;
    await server.services.github.syncNow(projectId);

    const view = TechDebtView.parse((await call("GET", `/projects/${projectId}/tech-debt`)).json());
    expect(view.repo).toBe("acme/widgets");
    expect(view.signals.issues.open).toBe(2);
    expect(view.signals.issues.unlabeled).toBe(0);
    expect(view.signals.issues.byLabel).toEqual([
      { label: "bug", count: 1 },
      { label: "tech-debt", count: 1 },
    ]);
    expect(view.signals.issues.aging).toEqual([
      { bucket: "week", count: 1 },
      { bucket: "month", count: 0 },
      { bucket: "quarter", count: 0 },
      { bucket: "older", count: 1 },
    ]);
    expect(view.signals.prs).toMatchObject({ open: 1, stale: 1, failingChecks: 1 });
    expect(view.signals.prs.attention).toEqual([
      expect.objectContaining({
        number: 3,
        title: "Red one",
        failingChecks: true,
        stale: true,
      }),
    ]);
    expect(view.findings).toEqual([]);

    const imported = ImportTechDebtResponse.parse(
      (await call("POST", `/projects/${projectId}/tech-debt/import`, { issueNumber: 1 })).json(),
    );
    expect(imported).toMatchObject({ created: 2, existing: 0, ignored: 1 });
    expect(imported.findings.map((f) => f.state).sort()).toEqual(["fixed", "open"]);

    const again = ImportTechDebtResponse.parse(
      (await call("POST", `/projects/${projectId}/tech-debt/import`, { issueNumber: 1 })).json(),
    );
    expect(again).toMatchObject({ created: 0, existing: 2, ignored: 1 });
    expect(
      server.services.store.listAfter(0, 10_000).filter((e) => e.type === "tech_debt.imported"),
    ).toHaveLength(1);

    const open = imported.findings.find((f) => f.state === "open");
    if (!open) throw new Error("no open finding");
    const updated = TechDebtFinding.parse(
      (
        await call("PATCH", `/projects/${projectId}/tech-debt/findings`, {
          source: open.source,
          externalId: open.externalId,
          state: "dismissed",
        })
      ).json(),
    );
    expect(updated.state).toBe("dismissed");
    const third = ImportTechDebtResponse.parse(
      (await call("POST", `/projects/${projectId}/tech-debt/import`, { issueNumber: 1 })).json(),
    );
    expect(third.findings.find((f) => f.externalId === open.externalId)?.state).toBe("dismissed");
    expect(
      TechDebtView.parse((await call("GET", `/projects/${projectId}/tech-debt`)).json()).counts,
    ).toEqual({ open: 0, fixed: 1, dismissed: 1 });

    const missing = await call("POST", `/projects/${projectId}/tech-debt/import`, {
      issueNumber: 99,
    });
    expect(missing.status).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "issue_not_synced" } });
  }, 120_000);
});
