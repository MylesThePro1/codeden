// A fake freecode app: answers JSON-line requests on stdin, like the real helper process.
import readline from "node:readline";

const state = process.env.FREECODE_UI_STATE || "chat";
const accessible = process.env.FREECODE_UI_ACCESSIBLE !== "0";
const model = process.env.FREECODE_UI_MODEL || "helium";
const fullAccess = process.env.FREECODE_UI_FULL_ACCESS !== "0";
const missingLabel = process.env.FREECODE_UI_MISSING_LABEL === "1";
const chats = new Map();
let counter = 0;
let lastTyped = "";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  let res;
  switch (req.cmd) {
    case "isAccessible":
      res = { ok: true, accessible };
      break;
    case "state":
      res = { ok: true, state, reason: state === "chat" ? undefined : "soft state" };
      break;
    case "newChat":
      counter++;
      res = { ok: true, chat: `chat-${counter}` };
      break;
    case "findChat":
      res = { ok: true, chat: chats.get(req.jobId) ?? null };
      break;
    case "currentModel":
      res = { ok: true, model };
      break;
    case "fullAccessOn":
      res = { ok: true, on: fullAccess };
      break;
    case "lastTyped":
      res = { ok: true, text: lastTyped };
      break;
    case "chatCount":
      res = { ok: true, count: chats.size };
      break;
    case "typeMessage": {
      if (missingLabel) {
        res = { ok: false, error: "missing label" };
        break;
      }
      lastTyped = req.text ?? "";
      const m = /CodeDen job: (cd-\w+)/.exec(req.text ?? "");
      if (m) chats.set(m[1], req.chat);
      res = { ok: true };
      break;
    }
    case "send":
      res = { ok: true };
      break;
    case "stop":
      res = { ok: true };
      break;
    default:
      res = { ok: false, error: "unknown cmd" };
  }
  process.stdout.write(JSON.stringify(res) + "\n");
});
