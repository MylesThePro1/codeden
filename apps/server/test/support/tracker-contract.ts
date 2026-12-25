import {
  type IssueTracker,
  TrackerCapabilities,
  TrackerIssue,
  type TrackerIssueRef,
  type TrackerRegistry,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** What an adapter hands the shared contract suite. */
export interface TrackerContractEnv {
  registry: TrackerRegistry;
  tracker: IssueTracker;
  /** The project the tracker answers for. */
  projectId: string;
  /** A project with no tracker (a local-only project). */
  untrackedProjectId: string;
  /** The account CodeDen writes as, as the backend knows it. */
  viewer: string;
}

/**
 * The conformance suite every `IssueTracker` adapter must pass (#180, mirroring upstream
 * #720 and #699): reads, writes, linkage and capabilities, all through the port so it runs
 * unchanged against any backend. Phase 1 identifies issues by number, so an adapter must
 * number them (the design doc's Phase 2 makes the key the identity).
 */
export function describeTrackerContract(
  name: string,
  make: () => Promise<{ env: TrackerContractEnv; close: () => Promise<void> }>,
): void {
  describe(`IssueTracker contract: ${name}`, () => {
    let env!: TrackerContractEnv;
    let close!: () => Promise<void>;
    beforeEach(async () => {
      const made = await make();
      env = made.env;
      close = made.close;
    });
    afterEach(() => close());

    const numberOf = (ref: TrackerIssueRef): number => {
      if (ref.number === null) throw new Error(`${ref.key} has no numeric id`);
      return ref.number;
    };
    const file = (title: string, labels: string[] = []) =>
      env.tracker.createIssue({ title, body: "A body", labels });

    it("resolves a tracker by project, and none for a project without one", async () => {
      expect(env.tracker.projectId).toBe(env.projectId);
      expect((await env.registry.forProjectId(env.projectId))?.projectId).toBe(env.projectId);
      expect((await env.registry.forProject({ id: env.projectId }))?.projectId).toBe(env.projectId);
      expect(await env.registry.forProjectId(env.untrackedProjectId)).toBeNull();
      expect(await env.registry.forProjectId("missing")).toBeNull();
    });

    it("reports a complete capability set", () => {
      const caps = env.tracker.capabilities();
      expect(TrackerCapabilities.parse(caps)).toEqual(caps);
      // The contract exercises labels and comments on every adapter.
      expect(caps.labels).toBe(true);
      expect(caps.comments).toBe(true);
    });

    it("names the account CodeDen writes as", async () => {
      expect(await env.tracker.viewerLogin()).toBe(env.viewer);
    });

    it("creates, lists and reads an issue", async () => {
      const ref = await file("A tracker issue", ["bug"]);
      expect(ref.title).toBe("A tracker issue");
      expect(ref.key).toBeTruthy();
      expect(ref.url).toMatch(/^https?:\/\//);
      expect(numberOf(ref)).toBeGreaterThan(0);

      const listed = await env.tracker.listIssues({ state: "open", labels: ["bug"] });
      const found = listed.find((i) => i.key === ref.key);
      expect(found).toMatchObject({
        projectId: env.projectId,
        key: ref.key,
        number: ref.number,
        state: "open",
        labels: ["bug"],
      });
      expect(found && TrackerIssue.parse(found)).toBeTruthy();

      const details = await env.tracker.getIssue(numberOf(ref));
      expect(details.key).toBe(ref.key);
      expect(details.recentComments).toEqual([]);
    });

    it("comments and changes labels", async () => {
      const ref = await file("Labels and comments", ["bug"]);
      const number = numberOf(ref);

      await env.tracker.setLabels(number, { add: ["factory"], remove: ["bug"] });
      const relabelled = await env.tracker.getIssue(number);
      expect(relabelled.labels).toContain("factory");
      expect(relabelled.labels).not.toContain("bug");

      const comment = await env.tracker.comment(number, "A contract comment");
      expect(comment.id).toBeTruthy();
      expect(comment.url).toBeTruthy();
      const discussed = await env.tracker.getIssue(number);
      expect(discussed.recentComments.map((c) => c.body)).toContainEqual(
        expect.stringContaining("A contract comment"),
      );
    });

    it("moves status: completed closes, started reopens", async () => {
      const number = numberOf(await file("Status"));
      await env.tracker.setStatus(number, "completed");
      expect((await env.tracker.getIssue(number)).state).toBe("closed");
      await env.tracker.setStatus(number, "started");
      expect((await env.tracker.getIssue(number)).state).toBe("open");
    });

    it("reads issue authors and commenters", async () => {
      const number = numberOf(await file("Authors"));
      await env.tracker.comment(number, "Written by the viewer");
      expect((await env.tracker.issueAuthor(number)).login).toBe(env.viewer);
      const who = await env.tracker.commenters(number, { pr: false });
      expect(who.map((c) => c.login)).toContain(env.viewer);
    });

    it("speaks the tracker's linkage language", () => {
      const keyword = env.tracker.closingKeywordFor(12);
      expect(keyword).toContain("12");
      expect(env.tracker.parseClosingRefs(keyword)).toContain(12);
      expect(env.tracker.parseClosingRefs("no issue reference here")).toEqual([]);
    });

    it("hands out the URL of an issue it returned", async () => {
      const ref = await file("Linked");
      expect(env.tracker.issueUrl(ref)).toBe(ref.url);
    });
  });
}
