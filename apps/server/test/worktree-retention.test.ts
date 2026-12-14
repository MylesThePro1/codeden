import type { Session } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { overRetainedCap } from "../src/services/sessions/worktree-cleanup";
import { sampleSession } from "./helpers";

const at = (n: number) => new Date(Date.UTC(2026, 10, n)).toISOString();
const session = (id: string, extra: Partial<Session>): Session => ({
  ...sampleSession,
  id,
  role: "agent",
  projectId: "p1",
  status: "idle",
  worktreePath: `/home/me/.codeden/wt/app/${id}`,
  updatedAt: at(1),
  ...extra,
});

describe("retained workspace cap", () => {
  it("releases the worst first: archived, then finished, then open, oldest first", () => {
    const sessions = [
      session("open-new", { updatedAt: at(10) }),
      session("open-old", { updatedAt: at(2) }),
      session("failed", { status: "failed", updatedAt: at(5) }),
      session("archived", { archivedAt: at(6), updatedAt: at(8) }),
    ];
    expect(overRetainedCap(sessions, 2, () => null).map((s) => s.id)).toEqual([
      "archived",
      "failed",
    ]);
  });

  it("counts protected and shared folders against the cap but never releases them", () => {
    const pinned = session("pinned", { workspace: { pinned: true } });
    const running = session("running", { status: "running" });
    const shared = session("shared-a", { worktreePath: "/home/me/.codeden/wt/app/one" });
    const alsoShared = session("shared-b", {
      worktreePath: "/home/me/.codeden/wt/app/one",
      status: "completed",
    });
    const clean = session("clean", { status: "completed", updatedAt: at(3) });
    const all = [pinned, running, shared, alsoShared, clean];
    // Four folders: the shared one counts once, and pinned or running ones count too.
    expect(overRetainedCap(all, 4, () => null)).toEqual([]);
    expect(
      overRetainedCap(all, 3, () => null).map((s) => s.id),
      "the completed session of the shared folder is released, never a protected one",
    ).toEqual(["shared-b"]);
    expect(overRetainedCap(all, 2, () => null).map((s) => s.id)).toEqual(["shared-b", "clean"]);
    expect(
      overRetainedCap(all, 1, (s) => (s.id === "clean" ? "In use" : null)).map((s) => s.id),
    ).toEqual(["shared-b"]);
  });

  it("does nothing under the cap", () => {
    expect(overRetainedCap([session("a", {})], 12, () => null)).toEqual([]);
  });
});
