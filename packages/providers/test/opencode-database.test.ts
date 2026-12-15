import { describe, expect, it } from "vitest";
import { isDatabaseContention, retryOnDatabaseContention } from "../src/opencode/database";
import { classifyOpenCodeError } from "../src/opencode/errors";

// The messages OpenCode's shared SQLite database produces under many sessions (issue #16).
const LOCKED = { type: "unknown", message: "Storage is in use by another process" };
const MIGRATION_RACE = {
  type: "unknown",
  message: "Failed to execute statement (cause: SQLiteError: table `account_state` already exists)",
};

describe("OpenCode's shared database", () => {
  it("is contention when another process holds the database", () => {
    expect(isDatabaseContention(new Error(LOCKED.message))).toBe(true);
    expect(isDatabaseContention(new Error(MIGRATION_RACE.message))).toBe(true);
    expect(isDatabaseContention(new Error("database is locked"))).toBe(true);
    expect(isDatabaseContention(new Error("database is busy"))).toBe(true);
    expect(isDatabaseContention(new Error("Invalid API key"))).toBe(false);
    expect(isDatabaseContention(undefined)).toBe(false);
  });

  it("classifies a turn that hit it as transient, so the session is continued", () => {
    expect(classifyOpenCodeError(LOCKED)).toEqual({ kind: "transient" });
    expect(classifyOpenCodeError(MIGRATION_RACE)).toEqual({ kind: "transient" });
  });

  it("keeps classifying everything else as before", () => {
    expect(
      classifyOpenCodeError({ type: "provider.auth", message: "Invalid API key", status: 401 }),
    ).toEqual({ kind: "auth" });
    expect(classifyOpenCodeError({ type: "unknown", message: "boom" })).toEqual({ kind: "fatal" });
  });

  it("retries contention and returns the result", async () => {
    const failures = [{ message: LOCKED.message }, { message: MIGRATION_RACE.message }];
    let calls = 0;
    const result = await retryOnDatabaseContention(async () => {
      calls += 1;
      const failure = failures.shift();
      if (failure) throw new Error(failure.message);
      return "done";
    }, [0, 0]);
    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  it("gives up after the last delay, and never retries anything else", async () => {
    let calls = 0;
    const busy = retryOnDatabaseContention(async () => {
      calls += 1;
      throw new Error(LOCKED.message);
    }, [0, 0]);
    await expect(busy).rejects.toThrow(LOCKED.message);
    expect(calls).toBe(3);

    calls = 0;
    const broken = retryOnDatabaseContention(async () => {
      calls += 1;
      throw new Error("Invalid API key");
    }, [0, 0]);
    await expect(broken).rejects.toThrow("Invalid API key");
    expect(calls).toBe(1);
  });
});
