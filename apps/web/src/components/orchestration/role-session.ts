import type { Session } from "@codeden/contracts";
import type { OrchestrationRole } from "@/lib/api/feature-apis";
import { useSnapshotData } from "@/lib/queries";

/**
 * The orchestrator or a project's PM session from the snapshot (`roleSessions` first). A retired
 * one (archived when the role moved to another provider, §8.1) doesn't count: the role shows as
 * not started until its next message starts a fresh session.
 *
 * Kept apart from `role-chat.tsx` (which renders the heavy thread view) so the shell can read
 * the session without pulling the thread into the entry chunk (apps/web/README.md).
 */
export function useRoleSession(
  role: OrchestrationRole,
  projectId: string | null,
): Session | undefined {
  return useSnapshotData((s) => {
    const ref =
      role === "orchestrator" ? s.roleSessions?.orchestrator : s.roleSessions?.pms[projectId ?? ""];
    const byRef = ref ? s.sessions.find((x) => x.id === ref && !x.archivedAt) : undefined;
    if (byRef) return byRef;
    return s.sessions
      .filter(
        (x) =>
          x.role === role &&
          !x.archivedAt &&
          (role === "orchestrator" || x.projectId === projectId),
      )
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  }, undefined);
}
