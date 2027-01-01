import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, SetupEnv } from "./support/setup-env";

const REPOSITORY = "create_github_repository";
/** Put together here, so this file holds no key itself. Counts only with no letter before it. */
const KEY = `sk-${"a1B2".repeat(10)}`;
/** As a program that knows no UTF-8 writes it: the letter is one byte, and no UTF-8. */
const LATIN1 = Buffer.from(`clé${KEY}\n`, "latin1");

let env: SetupEnv;
beforeEach(async () => {
  env = await SetupEnv.start();
});
afterEach(() => env.close());

describe("a key beside a letter of another character set", () => {
  it("stops the commit, and the push when a later commit deleted it", async () => {
    const { projectId, path } = await env.app();
    writeFileSync(join(path, "old.csv"), LATIN1);
    expect(await env.refused("commit_project", { projectId })).toContain("old.csv");

    git(path, "add", "--all");
    git(path, "commit", "--quiet", "-m", "one");
    git(path, "rm", "--quiet", "old.csv");
    git(path, "commit", "--quiet", "-m", "two");
    expect(await env.refused(REPOSITORY, { projectId })).toContain("old.csv");
    expect(env.repositories.size).toBe(0);
  });

  it("stops the push from a commit's message", async () => {
    const { projectId, path } = await env.app();
    const message = join(env.home, "message");
    writeFileSync(message, LATIN1);
    git(path, "add", "--all");
    // Without the setting, git turns the message into UTF-8.
    git(path, "-c", "i18n.commitEncoding=ISO-8859-1", "commit", "--quiet", "-F", message);
    const text = await env.refused(REPOSITORY, { projectId });
    expect(text).toContain("the messages of these commits");
    expect(text).toContain(git(path, "rev-parse", "--short", "HEAD"));
    expect(env.repositories.size).toBe(0);
  });
});
