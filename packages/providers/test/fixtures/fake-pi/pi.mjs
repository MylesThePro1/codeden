// A scripted stand-in for Pi in RPC mode (`pi --mode rpc`), in the shapes Pi documents (rpc.md,
// rpc-commands.md, json.md). It plays Pi with CodeDen's gate extension loaded, so the handshake
// and the tool-call dialogs are the real protocol. No model is ever called.
//   pi.mjs --version                    prints FAKE_PI_VERSION (default 1.10.0)
//   pi.mjs --help                       prints the flags CodeDen checks for
//   pi.mjs auth check ...               exit FAKE_PI_AUTH_EXIT (default 0), JSON with a reason
//   pi.mjs --print [...]                echoes stdin, or fails or hangs (FAKE_PI_PRINT=fail|hang)
//   pi.mjs --mode rpc [...]             serves the RPC protocol on stdio
// Environment:
//   FAKE_PI_LOG        every record the client sends, every gate answer and every argv, JSONL
//   FAKE_PI_SCRIPT     a JSON file of steps each `prompt` runs in order (see below)
//   FAKE_PI_NO_GATE=1  no gate handshake (a session whose extension never loaded)
//   FAKE_PI_ARGV       the file that gets this process's argv, one JSON array
//   FAKE_PI_FAIL_PROMPT=1  `prompt` answers success:false (a refused command)
//   FAKE_PI_SESSION_FILE  what get_state reports (default: the --session value, else a path)
//   FAKE_PI_SESSION_PER_PROCESS=1  get_state reports a fresh session file for this process
// Steps:
//   { "event": {...} }                       one session event on stdout
//   { "gate": { toolCallId, toolName, input, cwd } }
//                                            the gate's approval dialog; waits for the answer
//   { "dialog": { method, title, options } }  any other extension dialog; waits for the answer
//   { "settle": true }                       agent_settled (the run is over)
//   { "hang": true }                         wait for `abort` (then agent_settled, aborted)
//   { "command": "compact", "events": [...] } a compaction's own events, for the `compact` command
//   { "exit": <code> }                       exit the process mid-turn (a crash)
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const env = process.env;
const GATE_KEY = "codeden-gate";

const record = (entry) => {
  if (env.FAKE_PI_LOG) appendFileSync(env.FAKE_PI_LOG, `${JSON.stringify(entry)}\n`);
};

if (env.FAKE_PI_ARGV) writeFileSync(env.FAKE_PI_ARGV, JSON.stringify(args));
if (args[0] === "--version") {
  console.log(env.FAKE_PI_VERSION ?? "1.10.0");
  process.exit(0);
}
if (args[0] === "--help") {
  if (env.FAKE_PI_SLOW_HELP === "1") await new Promise((r) => setTimeout(r, 60_000));
  if (process.env.FAKE_PI_SILENT_HELP) process.exit(1);
  if (env.FAKE_PI_OLD_HELP === "1") {
    console.log("Usage: pi [options] [messages...]\n  -p, --print  run once\n  -h, --help   show this help");
    process.exit(0);
  }
  console.log(
    "Usage: pi [options] [messages...]\n  --mode <text|json|rpc>  output interface\n  --extension <path>     load an extension\n  --session <path|id>     resume a session\n  --provider <name>      restrict model lookup\n  --model <pattern>      select a model\n  --thinking <level>     reasoning level\n  --append-system-prompt <text|path>\n  --session-dir <dir>\n  --no-approve",
  );
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "check") {
  const exit = Number(env.FAKE_PI_AUTH_EXIT ?? 0);
  const reason = exit === 1 ? "credentials_not_configured" : exit === 2 ? "invalid" : "ready";
  console.log(JSON.stringify({ status: exit === 0 ? "ready" : "not_ready", reason }));
  process.exit(exit);
}
if (args[0] === "--print") {
  if (env.FAKE_PI_PRINT === "hang") await new Promise((resolve) => setTimeout(resolve, 60_000));
  if (env.FAKE_PI_PRINT === "fail") {
    console.error("400: no such model");
    process.exit(1);
  }
  console.log(`echo: ${readFileSync(0, "utf8")}`);
  process.exit(0);
}
if (args[0] !== "--mode" || args[1] !== "rpc") {
  console.error(`Unknown arguments: ${args.join(" ")}`);
  process.exit(1);
}

const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const gateLoaded = args.includes("--extension") || args.includes("-e");
const sessionFileArg = option("--session");
const sessionFile =
  env.FAKE_PI_SESSION_FILE ??
  (env.FAKE_PI_SESSION_PER_PROCESS === "1"
    ? `/tmp/codeden-pi/fake-session-${process.pid}.jsonl`
    : sessionFileArg) ??
  "/tmp/codeden-pi/fake-session-1.jsonl";
const sessionId = "fake-session-1";
record({ sessionFile });

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const model = {
  id: "claude-sonnet-4-20250514",
  name: "Claude Sonnet 4",
  provider: "anthropic",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 200000,
  maxTokens: 16384,
};

const script = env.FAKE_PI_SCRIPT
  ? JSON.parse(readFileSync(env.FAKE_PI_SCRIPT, "utf8"))
  : [
      { event: { type: "message_start", message: { role: "assistant", content: [] } } },
      {
        event: {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Done." },
        },
      },
      {
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            provider: "anthropic",
            model: model.id,
            content: [{ type: "text", text: "Done." }],
            usage: { input: 100, output: 5, cacheRead: 0, cacheWrite: 0 },
            stopReason: "stop",
          },
        },
      },
      { settle: true },
    ];
const promptSteps = script.filter((step) => !Array.isArray(step.followUps));
const followUpScripts = script.find((step) => Array.isArray(step.followUps))?.followUps ?? [];
let followUpIndex = 0;
let prompted = false;

/** The dialogs waiting for an `extension_ui_response`, by id. */
const dialogs = new Map();
let nextDialogId = 1;
let abortRun = () => {};

function askDialog(request) {
  const id = `dialog-${nextDialogId++}`;
  return new Promise((resolve) => {
    dialogs.set(id, resolve);
    send({ type: "extension_ui_request", id, ...request });
  });
}

/** Ask the gate the way Pi's extension API does: an `input` dialog whose answer is JSON. */
function askGate(call) {
  return askDialog({
    method: "input",
    title: JSON.stringify({ version: 1, ...call }),
    placeholder: GATE_KEY,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runScript(steps = promptSteps) {
  let stopped = false;
  abortRun = () => {
    stopped = true;
  };
  for (const step of steps) {
    if (stopped) break;
    if (step.gate) {
      // A tool call: Pi's gate asks CodeDen, and a denial is handed back to the model instead.
      const answer = await askGate(step.gate);
      record({ gate: step.gate, answer });
      const parsed = answer?.cancelled ? {} : JSON.parse(answer?.value ?? "{}");
      const allowed = parsed.decision === "allow_once" || parsed.decision === "allow_session";
      send({
        type: "tool_execution_end",
        toolCallId: step.gate.toolCallId,
        toolName: step.gate.toolName,
        result: {
          content: [{ type: "text", text: allowed ? (step.result ?? "ok") : (parsed.reason ?? "denied") }],
        },
        isError: !allowed,
        durationMs: allowed ? 7 : 1,
      });
      continue;
    }
    if (step.dialog) {
      // Only the dialogs wait for an answer; notify/setStatus/... are fire-and-forget.
      const waits = ["select", "confirm", "input", "editor"].includes(step.dialog.method);
      const id = `dialog-${nextDialogId++}`;
      const answer = waits
        ? await askDialog(step.dialog)
        : (send({ type: "extension_ui_request", id, ...step.dialog }), undefined);
      record({ dialog: step.dialog, answer });
      continue;
    }
    if (step.event) {
      send(step.event);
      continue;
    }
    if (step.settle) {
      send({ type: "agent_settled", aborted: stopped });
      return;
    }
    if (step.hang) {
      while (!stopped) await sleep(10);
      send({ type: "agent_settled", aborted: true });
      return;
    }
    if (step.exit !== undefined) {
      process.exit(step.exit);
    }
  }
  if (!steps.some((step) => step.settle || step.hang)) {
    send({ type: "agent_settled", aborted: stopped });
  }
}

/** The gate reports it is loaded, as CodeDen's extension does on `session_start`. */
if (gateLoaded && env.FAKE_PI_NO_GATE !== "1") {
  const mcpConfigPath = env.CODEDEN_PI_MCP_CONFIG;
  if (mcpConfigPath) {
    try {
      record({ mcpConfig: JSON.parse(readFileSync(mcpConfigPath, "utf8")) });
    } catch (error) {
      record({ mcpConfigError: String(error) });
    }
  }
  send({
    type: "extension_ui_request",
    id: "gate-status",
    method: "setStatus",
    statusKey: GATE_KEY,
    statusText: "ready",
  });
}

function answer(id, data) {
  send({
    type: "response",
    id,
    command: data?.command ?? "unknown",
    success: data?.success ?? true,
    data: data?.data,
  });
}

function handle(command) {
  switch (command.type) {
    case "get_state":
      answer(command.id, {
        data: {
          sessionId,
          sessionFile,
          model,
          thinkingLevel: "medium",
          isStreaming: false,
          messageCount: 0,
        },
      });
      return;
    case "get_available_models":
      answer(command.id, {
        data: {
          models: [
            model,
            {
              id: "gpt-5.6",
              name: "GPT-5.6",
              provider: "openai",
              reasoning: true,
              input: ["text"],
              contextWindow: 400000,
            },
          ],
        },
      });
      return;
    case "get_available_thinking_levels":
      answer(command.id, { data: { levels: ["off", "low", "medium", "high"] } });
      return;
    case "get_commands":
      answer(command.id, {
        data: {
          commands: [
            { name: "fix-tests", description: "Fix failing tests", source: "prompt" },
            { name: "review", description: "Review the diff", source: "extension" },
            { name: "skill:tdd", description: "Test first", source: "skill" },
          ],
        },
      });
      return;
    case "set_model":
      answer(command.id, { data: { ...model, id: command.modelId, provider: command.provider } });
      return;
    case "set_thinking_level":
      answer(command.id);
      return;
    case "prompt":
      if (env.FAKE_PI_FAIL_PROMPT === "1") {
        answer(command.id, { success: false, command: "prompt" });
        return;
      }
      answer(command.id, { command: "prompt", data: { disposition: "started" } });
      if (prompted && followUpScripts.length > 0) {
        void runScript(followUpScripts[followUpIndex++] ?? [{ settle: true }]);
      } else {
        prompted = true;
        void runScript();
      }
      return;
    // Like Pi, an idle session only queues a follow-up: no run starts.
    case "follow_up":
      answer(command.id, { command: "follow_up", data: { disposition: "queued" } });
      return;
    case "steer":
      answer(command.id, { data: { disposition: "queued" } });
      return;
    case "abort":
      abortRun();
      answer(command.id);
      return;
    case "compact": {
      const steps = script.find((step) => step.command === "compact")?.events ?? [
        { type: "compaction_start", reason: "manual" },
        {
          type: "compaction_end",
          reason: "manual",
          result: { summary: "Summary", tokensBefore: 1000, estimatedTokensAfter: 120 },
          aborted: false,
        },
      ];
      for (const event of steps) send(event);
      answer(command.id, {
        data: { summary: "Summary", tokensBefore: 1000, estimatedTokensAfter: 120 },
      });
      return;
    }
    default:
      answer(command.id, { success: false, command: command.type ?? "unknown" });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).replace(/\r$/, "");
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf("\n");
    if (!line.trim()) continue;
    const command = JSON.parse(line);
    record({ received: command });
    if (command.type === "extension_ui_response") {
      const resolve = dialogs.get(command.id);
      dialogs.delete(command.id);
      resolve?.(command);
      continue;
    }
    handle(command);
  }
});
process.stdin.on("end", () => process.exit(0));
