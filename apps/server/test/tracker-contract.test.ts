import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubFactoryPort } from "../src/services/factory/github-port";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { describeTrackerContract } from "./support/tracker-contract";

// The shared conformance suite (#180): a second tracker backend runs it unchanged.
describeTrackerContract("GitHub adapter", async () => {
  const env = createGithubEnv();
  const tracker = await env.service.trackers.forProjectId(env.githubProject.id);
  if (!tracker) throw new Error("the GitHub project has no tracker");
  return {
    env: {
      registry: env.service.trackers,
      tracker,
      projectId: env.githubProject.id,
      untrackedProjectId: env.localProject.id,
      viewer: "octo",
    },
    close: () => env.close(),
  };
});

describe("factory call sites through the tracker port", () => {
  let env: GithubEnv;
  beforeEach(() => {
    env = createGithubEnv();
  });
  afterEach(() => env.close());

  it("writes issues, comments and labels through IssueTracker", async () => {
    const port = new GithubFactoryPort(env.service);
    const ref = await port.createIssue(env.githubProject.id, {
      title: "From the factory",
      body: "Body",
      labels: ["factory"],
    });
    expect(env.gh.issues.get(ref.number)?.title).toBe("From the factory");

    await port.comment(env.githubProject.id, ref.number, "A factory comment");
    await port.labelIssue(env.githubProject.id, ref.number, ["queued"]);
    await port.closeIssue(env.githubProject.id, ref.number);

    const issue = env.gh.issues.get(ref.number);
    expect(issue?.comments.map((c) => c.body)).toContainEqual(
      expect.stringContaining("A factory comment"),
    );
    expect(issue?.labels).toContain("queued");
    expect(issue?.state).toBe("closed");
  });
});
