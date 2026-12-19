// Scripted ACP v1 stand-in for Kiro CLI V3 (`kiro-cli acp --agent-engine=v3`). No network or model calls.
// FAKE_KIRO_SCRIPT: a JSON file of steps each `session/prompt` runs in order:
//   { "update": {...} }                   a session/update notification
//   { "request": "<method>", "params" }   an agent request, waiting for the client's answer
//   { "hang": true }                      wait for session/cancel (the prompt then ends cancelled)
//   { "stopReason": "...", "usage": {} }  how the prompt ends (default end_turn)
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const env = process.env;
const record = (entry) => {
  if (env.FAKE_KIRO_LOG) appendFileSync(env.FAKE_KIRO_LOG, `${JSON.stringify(entry)}\n`);
};

if (args[0] === "--version") {
  console.log(`kiro-cli ${env.FAKE_KIRO_VERSION ?? "3.5.0"}`);
  process.exit(0);
}
if (args[0] === "whoami") {
  if (env.FAKE_KIRO_AUTH === "missing") {
    console.error("Not logged in. Run `kiro-cli login` to sign in.");
    process.exit(1);
  }
  console.log("Logged in with Builder ID\n\nEmail: dev@example.com");
  process.exit(0);
}
if (args.join(" ") !== "acp --agent-engine=v3") process.exit(1);

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const script = env.FAKE_KIRO_SCRIPT
  ? JSON.parse(readFileSync(env.FAKE_KIRO_SCRIPT, "utf8"))
  : [{ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } }];
const waiting = new Map();
let nextId = 1000;
let session = "kiro-1";
let cancel = () => {};

let model = "claude-sonnet-4.6";
let effort = "medium";
let mode = env.FAKE_KIRO_MODE ?? "default";
const setup = () => ({
  modes: {
    currentModeId: mode,
    availableModes: [
      { id: "default", name: "Default" },
      { id: "spec", name: "Spec" },
    ],
  },
  configOptions: [
    { id: "model", type: "select", category: "model", currentValue: model, options: [
      { value: "claude-sonnet-4.6", name: "Claude Sonnet 4.6" },
      { value: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
      { value: "auto", name: "Auto" },
    ]},
    { id: "effortLevel", type: "select", category: "effortLevel", currentValue: effort,
      options: (model === "claude-sonnet-4.6"
        ? ["low", "medium", "high", "xhigh", "max"]
        : ["low", "medium", "high"]).map((value) => ({ value, name: value })) },
  ],
});

/** Send an agent request and wait for the answer. */
function ask(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, (answer) => {
      record({ method: `answer:${method}`, params: answer });
      resolve(answer);
    });
    send({ id, method, params: { sessionId: session, ...params } });
  });
}

const update = (u) => send({ method: "session/update", params: { sessionId: session, update: u } });

async function prompt(msg) {
  let cancelled = false;
  const hang = new Promise((resolve) => {
    cancel = () => {
      cancelled = true;
      resolve();
    };
  });
  let end = { stopReason: "end_turn" };
  for (const step of script) {
    if (cancelled) break;
    if (step.update) update(step.update);
    else if (step.request) await ask(step.request, step.params ?? {});
    else if (step.hang) await hang;
    else if (step.stopReason) end = { stopReason: step.stopReason, ...(step.usage ? { usage: step.usage } : {}) };
  }
  send({ id: msg.id, result: cancelled ? { stopReason: "cancelled" } : end });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const resolve = waiting.get(msg.id);
    waiting.delete(msg.id);
    return resolve?.(msg.result ?? { error: msg.error });
  }
  record({ method: msg.method, params: msg.params });
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "kiro-cli", version: "3.5.0" },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true },
            mcpCapabilities: { http: true },
          },
          authMethods: [{ id: "kiro-login", name: "Log in to Kiro" }],
        },
      });
    case "session/new":
      if (env.FAKE_KIRO_AUTH === "missing") {
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required. Run kiro-cli login." } });
      }
      return send({ id: msg.id, result: { sessionId: session, ...setup() } });
    case "session/load":
      session = msg.params.sessionId;
      // Session history arrives before the reply.
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old answer" } });
      return send({ id: msg.id, result: setup() });
    case "session/set_mode":
      mode = msg.params.modeId;
      return send({ id: msg.id, result: {} });
    case "session/set_config_option":
      if (msg.params.configId === "model") {
        model = msg.params.value;
        effort = "medium";
      } else if (msg.params.configId === "effortLevel") {
        effort = msg.params.value;
      }
      return send({ id: msg.id, result: { configOptions: setup().configOptions } });
    case "session/prompt":
      return void prompt(msg);
    case "session/cancel":
      return cancel();
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
});
