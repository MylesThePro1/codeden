import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { MODEL_RETIRED_CODE } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DeepaiAdapter } from "../src/deepai/adapter";

/**
 * How a DeepAI turn's failure is classified (#658). The session used to mark every failure
 * `fatal`, so an overloaded service was never retried and a retired or rejecting model was
 * never benched — it kept being picked. Overload/busy/5xx must come out retryable (the
 * bounded endpoint retries or the automatic retry carry the backoff), and a model that is
 * gone or refuses requests must be an unavailable endpoint, so model health benches it and
 * the switcher picks another.
 */

let home: string;
const input = (text: string) => ({ text, attachments: [] });
const options = (extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId: "s1",
  role: "agent",
  cwd: home,
  model: "deepai/luna",
  autonomy: "unrestricted",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});

/** A stand-in for the CLI: it prints `lines`, then quits. */
async function adapter(lines: object[]): Promise<DeepaiAdapter> {
  const script = join(home, "cli.mjs");
  await writeFile(
    script,
    `for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line));`,
  );
  return new DeepaiAdapter({
    home,
    cli: { command: { kind: "native", path: process.execPath }, prefix: [script] },
  });
}

async function untilEnd(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
}

/** Run one turn whose CLI ends with a failed result line carrying `error`. */
async function failedTurn(error: string, status = "error"): Promise<AgentEvent> {
  const session = await (
    await adapter([{ type: "result", status, threadId: "thread-9", error }])
  ).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Go"));
  const seen = await untilEnd(events);
  await session.close();
  const last = seen.at(-1);
  expect(last?.type).toBe("turn.failed");
  return last as AgentEvent;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "deepai-"));
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

it.each([
  [
    "an overloaded inference service",
    "The inference service is overloaded. Please try again later.",
    "endpoint_unavailable",
  ],
  ["a busy model", "Model deepai/luna is busy, try again shortly.", "endpoint_unavailable"],
  ["a 5xx from the service", "503 Service Unavailable: upstream request failed", "transient"],
  [
    "a model that no longer exists",
    "Model deepai/luna is no longer available",
    "endpoint_unavailable",
  ],
  [
    "a model that rejects the request",
    "request rejected by model deepai/luna",
    "endpoint_unavailable",
  ],
])("classifies %s as retryable or a dead endpoint, not fatal", async (_name, error, kind) => {
  const failed = (await failedTurn(error)) as { error: { kind: string; code?: string } };
  expect(failed.error.kind).toBe(kind);
});

it("a retired model carries the retired code, so no retry is wasted on it", async () => {
  const failed = (await failedTurn("Model deepai/luna is no longer available")) as {
    error: { kind: string; code?: string };
  };
  expect(failed.error.code).toBe(MODEL_RETIRED_CODE);
});

it("still reads a sign-in failure as auth", async () => {
  const failed = (await failedTurn("401 Unauthorized: sign in again")) as {
    error: { kind: string };
  };
  expect(failed.error.kind).toBe("auth");
});

it("leaves a genuine fatal as fatal", async () => {
  const failed = (await failedTurn("invalid arguments: --model")) as {
    error: { kind: string };
  };
  expect(failed.error.kind).toBe("fatal");
});
