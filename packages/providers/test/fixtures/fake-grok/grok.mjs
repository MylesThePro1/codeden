// Scripted ACP v1 stand-in for `grok agent stdio`. No network or model calls.
// FAKE_GROK_SCRIPT: a JSON file of steps each `session/prompt` runs in order:
//   { "update": {...} }                   a session/update notification
//   { "request": "<method>", "params" }   an agent request, waiting for the client's answer
//   { "hang": true }                      wait for session/cancel (the prompt then ends cancelled)
//   { "stopReason": "...", "usage": {} }  how the prompt ends (default end_turn)
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const env = process.env;
const record = (entry) => {
  if (env.FAKE_GROK_LOG) appendFileSync(env.FAKE_GROK_LOG, `${JSON.stringify(entry)}\n`);
};

if (args[0] === "--version" || args[0] === "version") {
  console.log(env.FAKE_GROK_VERSION ?? "0.1.0");
  process.exit(0);
}
if (args.join(" ") !== "agent stdio") process.exit(1);

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const script = env.FAKE_GROK_SCRIPT
  ? JSON.parse(readFileSync(env.FAKE_GROK_SCRIPT, "utf8"))
  : [{ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } }];
const waiting = new Map();
let nextId = 1000;
let session = "grok-1";
let cancel = () => {};

let model = "grok-4.7";
const setup = () => ({
  configOptions: [
    {
      id: "model",
      type: "select",
      category: "model",
      currentValue: model,
      options: [
        { value: "grok-4.7", name: "Grok 4.7" },
        { value: "grok-4.6", name: "Grok 4.6" },
      ],
    },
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
          agentInfo: { name: "Grok Build ACP", version: "0.1.0" },
          agentCapabilities: {
            loadSession: env.FAKE_GROK_NO_LOAD === "1" ? false : true,
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true },
          },
          authMethods: [
            { id: "xai.api_key", name: "xAI API key" },
            { id: "cached_token", name: "Use the cached Grok login" },
          ],
        },
      });
    case "authenticate":
      if (env.FAKE_GROK_AUTH === "missing") {
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required." } });
      }
      return send({ id: msg.id, result: {} });
    case "session/new":
      if (env.FAKE_GROK_AUTH === "missing") {
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required." } });
      }
      return send({ id: msg.id, result: { sessionId: session, ...setup() } });
    case "session/load":
      session = msg.params.sessionId;
      // Session history arrives before the reply.
      update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old answer" } });
      return send({ id: msg.id, result: setup() });
    case "session/set_config_option":
      if (msg.params.configId === "model") model = msg.params.value;
      return send({ id: msg.id, result: { configOptions: setup().configOptions } });
    case "session/prompt":
      return void prompt(msg);
    case "session/cancel":
      return cancel();
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
});
