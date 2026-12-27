import { DelegateChildren } from "@codeden/contracts";
import { z } from "zod";
import type { AppServices } from "../../services/container";
import { defineTool, ToolError } from "../define";

/** Build the read-only view of a parent session's delegate children. */
function readChildren(services: AppServices, parentId: string) {
  const children = services.delegate.childrenOf(parentId);
  return children.map(({ session, record }) => ({
    session,
    record,
    usage: services.sessionRepo.find(session.id)?.usage ?? null,
  }));
}

const input = z.object({
  /** The parent session whose delegate children to list; defaults to the calling session. */
  sessionId: z.string().min(1).optional(),
});

function make(name: string) {
  return defineTool({
    name,
    description:
      "List a parent session's delegate children (read-only): each child's session row, delegate record (goal, group, state, result) and accumulated ledger usage. Returns an empty array when the session has no delegate children. Takes a session id, or the calling session when omitted.",
    roles: ["agent"],
    scope: "session",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    input,
    handler: async (
      { sessionId },
      { services, sessionId: callerSessionId, projectId: callerProjectId },
    ) => {
      const id = sessionId ?? callerSessionId;
      if (!id) throw new ToolError("list_delegate_children needs a session");
      const parent = services.sessionRepo.find(id)?.session;
      if (callerProjectId && parent?.projectId && callerProjectId !== parent.projectId) {
        throw new ToolError("list_delegate_children can only read sessions in this project");
      }
      const children = readChildren(services, id);
      // Validate the shape against the contract so the server and clients agree.
      DelegateChildren.parse(children);
      return children;
    },
  });
}

export const listDelegateChildren = make("list_delegate_children");
export const getDelegateChildren = make("get_delegate_children");
export const delegateChildren = make("delegate_children");
