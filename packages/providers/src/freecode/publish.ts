import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Pushes the job's branch and opens its pull request; resolves with the pull request's address. */
export type PublishPullRequest = (
  cwd: string,
  branch: string,
  title: string,
  body: string,
) => Promise<string>;

const run = promisify(execFile);

/**
 * Run by CodeDen, not by freecode's agent: freecode's shell has no GitHub sign-in of its own, and
 * this way it never gets one.
 */
export const publishWithGh: PublishPullRequest = async (cwd, branch, title, body) => {
  const options = { cwd, timeout: 120_000, windowsHide: true };
  await run("git", ["push", "-u", "origin", branch], options);
  const open = await run(
    "gh",
    ["pr", "list", "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url"],
    options,
  );
  if (open.stdout.trim()) return open.stdout.trim();
  const made = await run(
    "gh",
    ["pr", "create", "--head", branch, "--title", title, "--body", body],
    options,
  );
  return made.stdout.trim().split("\n").at(-1) ?? "";
};
