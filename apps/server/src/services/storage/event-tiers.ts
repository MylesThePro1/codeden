/** Event types whose payloads the projections written with them already hold. */
export const REDUNDANT_EVENT_TYPES = [
  "agent.usage.updated",
  "session.updated",
  "agent.item.delta",
  "message.queued",
  "message.dequeued",
  "factory.item.updated",
  "factory.loop.updated",
  "background.completed",
  "notice.delivered",
] as const;

/** Chat events: only compacted/pruned when the user opts in (`pruneChatHistory`). */
export const CHAT_EVENT_TYPES = [
  "agent.item.started",
  "agent.item.updated",
  "agent.item.completed",
  "agent.turn.started",
  "agent.turn.completed",
  "agent.turn.failed",
  "agent.turn.interrupted",
  "agent.thread.started",
  "agent.session.updated",
] as const;
