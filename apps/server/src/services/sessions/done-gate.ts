import type { Project, Session } from "@codeden/contracts";
import { covers, namedPaths } from "../factory/overlap";
import { readProjectConfig } from "../projects/project-config";
import { type RunnerDeps, runnerForSession } from "../runner-port";
import { sessionWorkdir } from "./workdir";

/** The result of the finish done gate: either it passes, or it names what is missing. */
export interface DoneGateResult {
  ok: boolean;
  missing: string[];
}

/**
 * Whether this session's finish should be verified by the done gate (§10.1 / #566).
 * Gated: agent sessions with a linked issue. Never gated: PM, orchestrator, read-only sessions,
 * sessions without a linked issue, or a project that turned the gate off.
 */
export function isDoneGateEligible(
  session: Session,
  projectConfig: { doneGate?: boolean } | null,
): boolean {
  if (projectConfig?.doneGate === false) return false;
  if (session.role !== "agent") return false;
  if (session.autonomy === "read_only") return false;
  if (!session.issue) return false;
  return true;
}

/** Extract file paths named by the issue (title and body). */
export function issueNamedPaths(issue: { title?: string | null; body?: string | null }): string[] {
  return namedPaths([issue.title ?? "", issue.body ?? ""].filter(Boolean).join("\n"));
}

/** True when the session has an open (or draft) pull request. */
export function hasOpenPr(session: Session): boolean {
  const state = session.pr?.state;
  return state === "open" || state === "draft";
}

/**
 * Verify a session's done claim. Returns the missing items (empty when the gate passes). Each
 * entry names exactly one missing thing so the agent can fix it.
 */
export function verifyDoneGate(input: {
  session: Session;
  issue: { title?: string | null; body?: string | null } | null;
  changedPaths: string[];
  tests?: string;
  /** True when there are changes but the actual file paths could not be listed. */
  diffPathsUnknown?: boolean;
}): DoneGateResult {
  const missing: string[] = [];

  if (!hasOpenPr(input.session)) {
    missing.push("no pull request is open yet");
  }

  if (!input.diffPathsUnknown && input.changedPaths.length === 0) {
    missing.push("no changes");
  } else if (!input.diffPathsUnknown && input.issue) {
    const named = issueNamedPaths(input.issue);
    if (named.length > 0) {
      const touched = named.some((p) =>
        input.changedPaths.some((c) => covers(p, c) || covers(c, p)),
      );
      if (!touched) {
        missing.push(`diff touches none of the paths named by the issue: ${named.join(", ")}`);
      }
    }
  }

  const tests = input.tests?.trim();
  if (!tests) {
    missing.push("test evidence is missing");
  }

  return { ok: missing.length === 0, missing };
}

/** Format a failed gate as a single message naming what is missing. */
export function doneGateMessage(result: DoneGateResult): string {
  if (result.ok) return "Done gate passed.";
  return `Done gate: ${result.missing.join("; ")}.`;
}

/**
 * Run the done gate for a finish call. Returns the failure message when the gate blocks the
 * finish, or null when the finish may proceed (not eligible, or all checks pass).
 */
export async function gateFinish(
  services: RunnerDeps & {
    sessionRepo: { get(id: string): Session };
    projects: { get(id: string): Project };
    github: {
      data: {
        issue(
          projectId: string,
          number: number,
        ): { title: string; body: string | null } | undefined;
      };
    };
  },
  sessionId: string,
  input: { outcome: string; tests?: string },
): Promise<string | null> {
  // Only gate a claimed done (success/partial). Failed/blocked is a report, not a done claim.
  if (input.outcome !== "success" && input.outcome !== "partial") return null;

  const session = services.sessionRepo.get(sessionId);
  let project: Project | null = null;
  if (session.projectId) {
    try {
      project = services.projects.get(session.projectId);
    } catch {
      project = null;
    }
  }
  const projectConfig = project ? readProjectConfig(project.path) : null;
  if (!isDoneGateEligible(session, projectConfig)) return null;

  const issue =
    session.issue && project
      ? (services.github.data.issue(project.id, session.issue.number) ?? {
          title: session.issue.title ?? "",
          body: null,
        })
      : session.issue
        ? { title: session.issue.title ?? "", body: null }
        : null;

  const changedPaths = await collectChangedPaths(services, session, project);
  const result = verifyDoneGate({ session, issue, changedPaths: changedPaths ?? [], tests: input.tests, diffPathsUnknown: changedPaths === null });
  return result.ok ? null : doneGateMessage(result);
}

async function collectChangedPaths(
  services: RunnerDeps,
  session: Session,
  project: Project | null,
): Promise<string[] | null> {
  const runner = runnerForSession(services, session.id);
  const cwd = sessionWorkdir(session);
  const base = session.baseBranch ?? project?.defaultBranch ?? "main";
  const refs = [base, `origin/${base}`];
  for (const ref of refs) {
    try {
      const diff = await runner.request({ name: "git.diff", cwd, fromRef: ref }, 120_000);
      const files = diff.files ?? [];
      const names = files.flatMap((f) => [f.path, f.oldPath]).filter((p): p is string => Boolean(p));
      return [...new Set(names)];
    } catch {
      // try next ref
    }
  }
  // Fall back to status only (uncommitted changes, or ahead commits without a resolvable base).
  try {
    const status = await runner.request({ name: "git.status", cwd }, 30_000);
    const paths = status.files.map((f) => f.path).filter(Boolean);
    if (paths.length > 0) return paths;
    // Clean worktree but commits ahead of upstream: there are changes, but we don't know the paths.
    if (status.ahead > 0) return null;
    return [];
  } catch {
    // Can't verify diff; treat as no changes so the gate fails closed.
    return [];
  }
}
