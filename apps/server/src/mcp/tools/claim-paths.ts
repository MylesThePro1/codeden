import { ClaimPathsRequest } from "@codeden/contracts";
import { defineTool, ToolError } from "../define";
import { projectFor } from "./shared/helpers";

/** `claim_paths`: an agent claims or releases its own repository-relative paths. */
export const claimPaths = defineTool({
  name: "claim_paths",
  description:
    'Claim or release repository-relative paths for the work you are doing in this project, so CodeDen\'s live path ownership shows what this session owns. Use `action: "claim"` before editing paths and `action: "release"` when you no longer own them. Paths must be relative without `..`, absolute paths or backslashes; they are trimmed, normalized and deduplicated. Only this session\'s agent-owned claims change: releasing never removes factory-derived claims, and claims end when the session stops or is archived or the project is archived.',
  roles: ["agent"],
  scope: "project",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  input: ClaimPathsRequest,
  handler: async (input, { services, projectId, sessionId }) => {
    projectFor(services, projectId);
    const session = sessionId ? services.sessionRepo.find(sessionId)?.session : undefined;
    if (!session) throw new ToolError("claim_paths needs a session");
    if (session.role !== "agent" || session.projectId !== projectId) {
      throw new ToolError("claim_paths can only change paths for an agent session in this project");
    }
    const result = services.factory.updatePathClaims(projectId, session.id, input);
    return { action: input.action, ...result };
  },
});
