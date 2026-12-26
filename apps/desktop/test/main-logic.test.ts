import { describe, expect, it } from "vitest";
import { allowPermission, externalUrl, isServerUrl, redactToken } from "../src/main/security";
import { planServer } from "../src/main/server-plan";

describe("attach or start (§17)", () => {
  const lock = { pid: 42, port: 4317, version: "0.1.1", startedAt: "2026-11-08T10:00:00.000Z" };
  const deps = (over: Partial<Parameters<typeof planServer>[1]> = {}) => ({
    readLock: () => lock,
    isAlive: () => true,
    healthy: async () => true,
    ...over,
  });

  it("attaches to a live, answering server for the same home", async () => {
    expect(await planServer("/h", deps())).toEqual({ kind: "attach", lock });
  });

  it("starts its own when the lock is missing, stale, dead or not answering", async () => {
    expect(await planServer("/h", deps({ readLock: () => null }))).toEqual({ kind: "start" });
    expect(await planServer("/h", deps({ readLock: () => ({ pid: "x" }) }))).toEqual({
      kind: "start",
    });
    expect(await planServer("/h", deps({ isAlive: () => false }))).toEqual({ kind: "start" });
    expect(await planServer("/h", deps({ healthy: async () => false }))).toEqual({
      kind: "start",
    });
  });
});

describe("window security", () => {
  const origin = "http://127.0.0.1:4317";

  it("keeps navigation on the server origin", () => {
    expect(isServerUrl(`${origin}/inbox`, origin)).toBe(true);
    expect(isServerUrl("http://127.0.0.1:4318/", origin)).toBe(false);
    expect(isServerUrl("http://localhost:4317/", origin)).toBe(false);
    expect(isServerUrl("not a url", origin)).toBe(false);
  });

  it("hands only web and mail links to the OS", () => {
    expect(externalUrl("https://github.com/x")).toBe("https://github.com/x");
    expect(externalUrl("mailto:a@b.c")).toBe("mailto:a@b.c");
    for (const bad of [
      "file:///C:/Windows/system32/calc.exe",
      "javascript:alert(1)",
      "ms-settings:",
      "x",
    ]) {
      expect(externalUrl(bad), bad).toBeNull();
    }
  });

  it("grants the microphone and notifications to the server's pages only", () => {
    expect(allowPermission("notifications", `${origin}/`, origin)).toBe(true);
    expect(allowPermission("media", `${origin}/`, origin, ["audio"])).toBe(true);
    expect(allowPermission("media", `${origin}/`, origin, ["video"])).toBe(false);
    expect(allowPermission("media", `${origin}/`, origin, [])).toBe(false);
    expect(allowPermission("geolocation", `${origin}/`, origin)).toBe(false);
    expect(allowPermission("notifications", "https://evil.test/", origin)).toBe(false);
  });
});

describe("redactToken", () => {
  it("hides the install token in a failed launch-URL load", () => {
    const error =
      "Error: ERR_FAILED (-2) loading 'http://127.0.0.1:48253/?token=e7eaecd47bde&next=/inbox'";
    expect(redactToken(error)).toBe(
      "Error: ERR_FAILED (-2) loading 'http://127.0.0.1:48253/?token=[redacted]&next=/inbox'",
    );
    expect(redactToken("no token here")).toBe("no token here");
  });
});
