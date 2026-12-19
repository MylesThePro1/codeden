import { describe, expect, it } from "vitest";
import { isDatabaseContention, retryOnDatabaseContention } from "../src/opencode/database";
import { classifyOpenCodeError } from "../src/opencode/errors";
import {
  databaseFailure,
  describeDatabaseFailure,
  withDatabaseDetail,
} from "../src/util/database-error";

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

  it("reads the real SQLite code, message and statement out of a wrapped failure", () => {
    const wrapped = new Error("Failed to execute statement", {
      cause: Object.assign(new Error("database is locked"), {
        code: "SQLITE_BUSY",
        errcode: 5,
        statement: 'INSERT INTO "event" ("seq") VALUES (?)',
      }),
    });
    expect(databaseFailure(wrapped)).toMatchObject({
      code: "SQLITE_BUSY",
      kind: "busy",
      statement: 'INSERT INTO "event" ("seq") VALUES (?)',
    });
    const reason = describeDatabaseFailure(wrapped) ?? "";
    expect(reason).toContain("SQLITE_BUSY");
    expect(reason).toContain("database is locked");
    expect(reason).toContain('INSERT INTO "event"');
    // The turn's reason keeps the wrapper's words and gains the detail.
    expect(withDatabaseDetail("Failed to execute statement", wrapped)).toContain("SQLITE_BUSY");
    expect(classifyOpenCodeError({ type: "unknown", message: reason })).toEqual({
      kind: "transient",
    });
  });

  it("tells a full disk and an oversized value from contention: no retry", () => {
    const full = Object.assign(new Error("database or disk is full"), { errcode: 13 });
    expect(databaseFailure(full)).toMatchObject({ code: "SQLITE_FULL", kind: "full" });
    expect(isDatabaseContention(full)).toBe(false);
    expect(classifyOpenCodeError({ type: "unknown", message: full.message })).toEqual({
      kind: "fatal",
    });

    const big = Object.assign(new Error("string or blob too big"), { code: "SQLITE_TOOBIG" });
    expect(databaseFailure(big)).toMatchObject({ code: "SQLITE_TOOBIG", kind: "too_large" });
    expect(classifyOpenCodeError({ type: "unknown", message: big.message })).toEqual({
      kind: "fatal",
    });

    // A file that merely already exists is not a database failure.
    expect(databaseFailure(new Error("ENOENT: file already exists"))).toBeUndefined();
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
