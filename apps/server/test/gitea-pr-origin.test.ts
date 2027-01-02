import { describe, expect, it } from "vitest";
import type { FetchedPr } from "../src/services/github/graphql";
import { openingSession, PrLookups } from "../src/services/github/pr-origin";
import type { GithubStore } from "../src/services/github/store";

/** PRs an agent opened with `gt` or `tea` on a Gitea project (§9 "Session linkage"). */

const url = "https://git.example.com/acme/app/pulls/7";

/** The session found for PR 7 when session `s1` ran `command` as the PR was created. */
function sessionFor(command: string, text = "") {
  const store = {
    projectSessions: () => [
      {
        id: "s1",
        role: "agent",
        startedBy: { kind: "user" },
        cwd: "/wt/s1",
        createdAt: "2026-12-01T09:00:00Z",
      },
    ],
    commandsDuring: () => [
      { sessionId: "s1", item: { command, status: "completed", output: { text } } },
    ],
  } as unknown as GithubStore;
  const node = {
    url,
    state: "OPEN",
    author: { login: "ana" },
    createdAt: "2026-12-01T10:00:00Z",
    headRefName: "own-name",
  };
  return openingSession(store, "p", { node, viewer: "ana" } as unknown as FetchedPr);
}

describe("PRs opened with a Gitea CLI", () => {
  it.each<[command: string, text?: string]>([
    ["gt pr create --head own-name --yes"],
    ["gt -R acme/app pr new -H own-name"],
    ["tea pulls c -r acme/app -d '-R x' --head own-name"],
    ["gt pr create --fill", `${url}\n`],
    ["gt api repos/acme/app/pulls -f head=own-name -f base=main"],
    [
      "gt api repos/acme/app/pulls -f head=own-name --jq .url",
      "https://git.example.com/api/v1/repos/acme/app/pulls/7",
    ],
    ["tea api -X POST /api/v1/repos/acme/app/pulls -d '{}'", `{"html_url":"${url}"}`],
  ])("links %s", (command, text) => {
    expect(sessionFor(command, text)).toBe("s1");
  });

  it.each([
    "gt pr view 7",
    "tea pr 7",
    "tea pr ls",
    "gt api repos/acme/app/pulls",
    "gt pr create -R acme/other --head own-name",
    "tea pr create -r acme/other --head own-name",
  ])("doesn't link %s", (command) => {
    expect(sessionFor(command, url)).toBeNull();
  });

  // Maybe for another repository, so the branch alone isn't enough.
  it.each([
    "GITEA_CLI_REPO=acme/other gt pr create --head own-name",
    "GITEA_CLI_HOST=git.other.org gt pr create --head own-name",
    "gt --cwd ../other pr create --head own-name",
    "tea pr create -l other --head own-name",
    "gt pr create --web --head own-name",
  ])("doesn't link %s without the URL", (command) => {
    expect(sessionFor(command)).toBeNull();
  });

  it("doesn't link by branch a command that printed another repository's PR", () => {
    const other = "https://git.example.com/acme/other/pulls/7";
    expect(sessionFor("gt pr create --head own-name", other)).toBeNull();
  });

  it("counts a look only when Gitea said which account read the PR", () => {
    const lookups = new PrLookups(() => Date.parse("2026-12-01T10:00:00Z"));
    const pr = { url, createdAt: "2026-12-01T10:00:00Z" };
    lookups.take([{ node: pr, viewer: null } as FetchedPr]);
    expect(lookups.due(pr)).toBe(true);
    lookups.take([{ node: pr, viewer: "ana" } as FetchedPr]);
    expect(lookups.due(pr)).toBe(false);
  });
});
