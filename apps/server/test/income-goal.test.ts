import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IncomeGoalProgress } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { allTools } from "../src/mcp/tools";
import type { Exec } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);
const PATH = "/orchestration/orchestrator/income-goal";
let home: string;
let dataDir: string;
let server: RunningServer;

const fakeExec: Exec = async (command, args) => {
  const key = [command, ...args].join(" ");
  const ok = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: command,
  });
  if (key === "codex --version") return ok("codex-cli 0.160.1");
  if (key === "codex login status") return ok("Logged in using ChatGPT");
  return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
};

const start = async (): Promise<RunningServer> =>
  startServer({
    port: 0,
    dataDir,
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec: fakeExec,
    userHome: join(home, "user"),
  });

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-income-"));
  dataDir = join(home, "data");
  server = await start();
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as unknown };
};

const progress = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body);
  expect(res.status).toBe(200);
  return IncomeGoalProgress.parse(res.json());
};

describe("income goal over HTTP (Control page, owner-only)", () => {
  it("walks unset → goal set (missing) → figure pasted (known) → cleared → unset", async () => {
    expect(await progress("GET", PATH)).toMatchObject({
      state: "unset",
      goalAmount: null,
      currentAmount: null,
      reached: false,
    });

    // No figure before a goal.
    const early = await call("POST", `${PATH}/figure`, { currentAmount: 10 });
    expect(early.status).toBe(400);
    expect(early.json()).toMatchObject({ error: { code: "income_goal_unset" } });

    const missing = await progress("PUT", PATH, {
      goalAmount: 5000,
      period: "monthly",
      currency: "USD",
    });
    expect(missing).toMatchObject({
      state: "unknown",
      unknownReason: "missing",
      goalAmount: 5000,
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
    });

    const known = await progress("POST", `${PATH}/figure`, {
      currentAmount: 1250,
      sourceLabel: "Payout account",
    });
    expect(known).toMatchObject({
      state: "known",
      currentAmount: 1250,
      remainingAmount: 3750,
      percentComplete: 25,
      reached: false,
      sourceLabel: "Payout account",
    });
    expect(known.updatedAt).toBeTruthy();
    expect(Date.parse(known.updatedAt ?? "")).toBeLessThanOrEqual(Date.now());
    expect(await progress("GET", PATH)).toEqual(known);

    // Clearing the figure goes back to unknown (missing), never to zero.
    expect(await progress("DELETE", `${PATH}/figure`)).toMatchObject({
      state: "unknown",
      unknownReason: "missing",
      currentAmount: null,
      updatedAt: null,
    });

    // A fresh paste defaults the source label, then clearing the goal unsets everything.
    const again = await progress("POST", `${PATH}/figure`, { currentAmount: 5000 });
    expect(again).toMatchObject({ state: "known", reached: true, sourceLabel: "Manual entry" });
    expect(await progress("DELETE", PATH)).toMatchObject({
      state: "unset",
      goalAmount: null,
      currentAmount: null,
    });
  });

  it("keeps a pasted zero known at 0%, distinct from missing", async () => {
    await progress("PUT", PATH, { goalAmount: 5000, period: "monthly", currency: "USD" });
    expect(await progress("POST", `${PATH}/figure`, { currentAmount: 0 })).toMatchObject({
      state: "known",
      currentAmount: 0,
      percentComplete: 0,
      remainingAmount: 5000,
    });
  });

  it("reads a stale figure as unknown after a restart, naming its source", async () => {
    await progress("PUT", PATH, { goalAmount: 5000, period: "monthly", currency: "USD" });
    await progress("POST", `${PATH}/figure`, {
      currentAmount: 1250,
      sourceLabel: "Payout account",
    });

    // Age the paste by 40 days in the settings file, then restart on the same home: the
    // scripted source is a pasted value with an old stamp, no live call involved.
    await server.close();
    const file = join(dataDir, "settings.json");
    expect(existsSync(file)).toBe(true);
    const settings = JSON.parse(readFileSync(file, "utf8")) as {
      incomeGoal: { updatedAt: string };
    };
    settings.incomeGoal.updatedAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
    writeFileSync(file, JSON.stringify(settings));
    server = await start();

    const stale = await progress("GET", PATH);
    expect(stale).toMatchObject({
      state: "unknown",
      unknownReason: "stale",
      currentAmount: null,
      remainingAmount: null,
      percentComplete: null,
      reached: false,
      sourceLabel: "Payout account",
    });
    expect(stale.updatedAt).toBe(settings.incomeGoal.updatedAt);
  });

  it("never stores a smuggled secret: extra request fields are dropped", async () => {
    const sentinel = "sk-test-sentinel-secret-value";
    await progress("PUT", PATH, { goalAmount: 5000, period: "monthly", currency: "USD" });
    const res = await call("POST", `${PATH}/figure`, {
      currentAmount: 1250,
      sourceLabel: "Manual entry",
      apiKey: sentinel,
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(sentinel);
    const file = join(dataDir, "settings.json");
    expect(readFileSync(file, "utf8")).not.toContain(sentinel);
  });

  it("exposes no agent tool that could edit the goal or the figure", () => {
    const names = allTools.map((t) => t.name);
    expect(names.some((n) => /income|goal/i.test(n))).toBe(false);
  });
});
