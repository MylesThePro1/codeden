import { DelegateTaskRequest } from "@codeden/contracts";
import { defineTool } from "../define";
import { describeProviderParam } from "./shared/provider-choices";

/**
 * `delegate_task` (#88): a coding session hands bounded work to an ordinary child session on
 * any provider/model. The child starts through the same machinery as `start_session`
 * (worktree/conflict checks, data-use gate) with permissions normally capped at the parent's
 * (on an Unrestricted default a non-read-only child runs Unrestricted, #699), and its
 * result comes back async as one message per group. A child can never approve its own
 * requests: approvals wait in the user's inbox, and the parent is told about them.
 */
export const delegateTask = defineTool({
  name: "delegate_task",
  description:
    "Delegate one bounded piece of work to a new child session, on any provider and model, and keep working: this returns immediately and the child's result arrives later as ONE message per group (children sharing a group come back together). The child is an ordinary session linked to you (parentSessionId), starts with permissions capped at the lower of yours, the autonomy you name and any preset's cap (on an Unrestricted default, children get Unrestricted, except read-only presets (architect, review) or an explicit read_only, which stay read-only and never ask for approval), counts against the project cost ledger, and is refused at spawn when its model may train in a project that blocks training models. At most 3 delegate children work for you at once, and a delegate child cannot delegate further. With outputSchema, the child's result must be JSON matching it: CodeDen allows exactly one correction turn, then keeps the raw result flagged schema_valid: false. A child's approvals and questions go to the user's inbox, never to itself or to you to approve; you are told when one is waiting. Presets: architect (read-only plan, no edits), editor (implement, usually from an architect's plan passed as context), review (read-only review of the current changes). worktree 'none' (default) shares your folder; 'copy' gives the child its own worktree and branch. Parallel children that edit should use 'copy': children sharing one folder are kept apart by the shared-checkout guards. Checking a child: nothing to poll — its grouped result message is the signal.",
  roles: ["agent"],
  scope: "session",
  alwaysLoad: true,
  describeInput: describeProviderParam(
    "provider",
    "Leave it out (or 'auto') to delegate on your own provider; name another loaded provider to delegate cross-provider.",
    "An id that isn't loaded is refused. The model's data-use label is checked at spawn when the project blocks models that may train.",
  ),
  input: DelegateTaskRequest,
  handler: async (input, { services, sessionId, projectId }) => {
    const started = await services.delegate.delegate(input, {
      parentSessionId: sessionId,
      projectId,
    });
    return {
      status: started.status,
      childSessionId: started.childSessionId,
      group: started.group,
      ...(started.groupSize ? { groupSize: started.groupSize } : {}),
      ...(started.preset ? { preset: started.preset } : {}),
      provider: started.provider,
      model: started.model,
      autonomy: started.autonomy,
      worktree: started.worktree,
      message:
        "Delegated. The result will arrive as one grouped message in this session when the child (and any others in its group) reports; keep working meanwhile.",
    };
  },
});
