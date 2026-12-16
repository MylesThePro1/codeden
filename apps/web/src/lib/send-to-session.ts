import type { Session, UserInputInit } from "@codeden/contracts";
import type { CodeDenClient, SendMode } from "@/lib/api";
import { checkThreadAttachGate } from "./thread-attach";

/**
 * Send a message to a session the way the composer does. Agent sessions take it directly
 * (sent now, or queued behind a running turn); orchestrator and PM sessions go through
 * orchestration, which adds the fresh status digest (§8.4). A message carrying `@thread`
 * attach blocks first passes the #45 gate for this session's project/model (#91): a private
 * project's excerpt refused here never leaves the composer.
 */
export async function sendToSession(
  client: CodeDenClient,
  session: Session,
  input: UserInputInit,
  mode: SendMode,
): Promise<void> {
  const refusal = await checkThreadAttachGate(client, input.text, {
    projectId: session.projectId,
    providerId: session.provider,
    modelId: session.model,
  });
  if (refusal) throw new Error(refusal);
  if (session.role === "agent") return client.sendMessage(session.id, input, mode);
  await client.orchestration.send(
    session.role,
    session.projectId,
    input,
    mode === "steer" ? "steer" : "queue",
  );
}
