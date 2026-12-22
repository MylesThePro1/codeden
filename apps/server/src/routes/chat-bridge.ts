import { SetChatBridgeRequest } from "@codeden/contracts";
import { type Context, Hono } from "hono";
import { isRemoteRequest } from "../security";
import type { ChatBridgeService } from "../services/chat-bridge/chat-bridge-service";
import { forbidden } from "../services/errors";
import { jsonBody } from "./validate";

/** The bridge holds a webhook or bot secret: it is managed on this computer only. */
function requireLocal(c: Context): void {
  if (isRemoteRequest(c)) {
    throw forbidden("The chat bridge can only be managed on the computer running CodeDen.");
  }
}

/**
 * `/api/chat-bridge` (#272): switch the bridge, choose Discord/Slack/Telegram, set its
 * write-only secret and Telegram chat, and post a test message. Responses never carry the
 * secret, and a signed-in remote device can't change it.
 */
export function chatBridgeRoutes(chatBridge: ChatBridgeService) {
  return new Hono()
    .get("/", async (c) => {
      requireLocal(c);
      return c.json(await chatBridge.status());
    })
    .put("/", jsonBody(SetChatBridgeRequest), async (c) => {
      requireLocal(c);
      return c.json(await chatBridge.configure(c.req.valid("json")));
    })
    .post("/test", async (c) => {
      requireLocal(c);
      return c.json(await chatBridge.test());
    });
}
