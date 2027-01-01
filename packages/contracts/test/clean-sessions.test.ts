import { expect, it } from "vitest";
import { defaultSettings, SessionOptions, Settings } from "../src";

it("round-trips the clean sessions switch, off by default", () => {
  expect(defaultSettings().cleanSessions).toEqual({});
  const settings = Settings.parse({ cleanSessions: { p1: true, p2: false } });
  expect(settings.cleanSessions).toEqual({ p1: true, p2: false });
  expect(Settings.parse(JSON.parse(JSON.stringify(settings)))).toEqual(settings);

  const base = { sessionId: "s1", role: "agent", cwd: "/repo", autonomy: "auto" };
  expect(SessionOptions.parse(base).cleanSession).toBeUndefined();
  const options = SessionOptions.parse({ ...base, cleanSession: true });
  expect(options.cleanSession).toBe(true);
  expect(SessionOptions.parse(JSON.parse(JSON.stringify(options)))).toEqual(options);
});
