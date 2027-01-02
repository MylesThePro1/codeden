import type { PhoneNotificationStatus } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";

/**
 * Phone notifications (§11.1): the last delivery's failure, and a test message. The settings
 * themselves go through `PATCH /api/settings` (`notifications.phone`); the token is a secret
 * (`ntfy.token` / `gotify.token`), set from the settings panel's own field.
 */
export function phoneNotificationRoutes(s: AppServices) {
  return new Hono()
    .get("/phone", (c) => {
      const body: PhoneNotificationStatus = s.phone.status();
      return c.json(body);
    })
    .post("/phone/test", async (c) => {
      const body: PhoneNotificationStatus = await s.phone.test();
      return c.json(body);
    });
}
