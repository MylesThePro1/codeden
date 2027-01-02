import { PhoneNotificationStatus } from "@codeden/contracts";
import type { Fetcher } from "./http";
/** Phone notifications (§11.1): the last delivery's failure, and a test message. */
export interface PhoneNotificationsApi {
  status(): Promise<PhoneNotificationStatus>;
  /** Post a test message to the configured service. Throws when it is not set up. */
  test(): Promise<PhoneNotificationStatus>;
}

export function httpPhoneNotificationsApi(http: Fetcher): PhoneNotificationsApi {
  const parse = (v: unknown) => PhoneNotificationStatus.parse(v);
  return {
    status: () => http.get("/notifications/phone", parse),
    test: () => http.post("/notifications/phone/test", {}, parse),
  };
}

/** In-memory phone notifications for the mock client: nothing is sent anywhere. */
export function mockPhoneNotificationsApi(): PhoneNotificationsApi {
  return {
    status: () => Promise.resolve({ lastFailure: null }),
    test: () => Promise.resolve({ lastFailure: null }),
  };
}
