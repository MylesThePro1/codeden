import {
  foldSearchText,
  type Item,
  type ModelInfo,
  modelMayTrain,
  type Project,
  type ProviderInfo,
  projectBlocksTraining,
  type Session,
  type SessionSnapshot,
  type Snapshot,
  splitSender,
} from "@codeden/contracts";

/**
 * `@thread` attach (#91): reference another session from a composer message. The attach inserts
 * a bounded excerpt (token-capped, never the whole transcript) with a link back to the source
 * thread. At send time the #45 data policy is consulted for the TARGET project/model: a private
 * project's excerpt must not be sent cross-project to a model that may train, and the send is
 * refused with the reason instead of leaking it.
 */

/** Most tokens one attached thread excerpt may hold (estimated at ~4 chars per token). */
export const THREAD_ATTACH_MAX_TOKENS = 2000;
/** The character cap behind {@link THREAD_ATTACH_MAX_TOKENS}. */
export const THREAD_ATTACH_MAX_CHARS = THREAD_ATTACH_MAX_TOKENS * 4;

/** Rough token estimate for `text` (~4 chars per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface ThreadExcerpt {
  text: string;
  /** The thread was longer than the cap: the excerpt is its most recent part. */
  truncated: boolean;
  /** Characters in the full excerpt source (every message), before capping. */
  totalChars: number;
  messageCount: number;
}

const senderLabel = (from: string): string =>
  from === "orchestrator" ? "Orchestrator" : from === "pm" ? "Project manager" : "You";

/** One excerpt line for a root-thread item; null for items that are not messages. */
function excerptLine(item: Item): string | null {
  switch (item.kind) {
    case "user_message": {
      const { from, text } = splitSender(item.input.text, item.input.from);
      return text.trim() ? `${senderLabel(from)}: ${text.trim()}` : null;
    }
    case "assistant_message":
      return item.text.trim() ? `Agent: ${item.text.trim()}` : null;
    case "plan":
      return item.text.trim() ? `Plan: ${item.text.trim()}` : null;
    default:
      return null;
  }
}

/**
 * The bounded excerpt of a session snapshot: its root thread's prompts, replies and plans in
 * order (reasoning, tool output and diffs left out, as in transcript search). Over the cap the
 * excerpt keeps the most recent messages, so the current state of the source work survives.
 */
export function threadExcerpt(
  snap: SessionSnapshot,
  maxChars = THREAD_ATTACH_MAX_CHARS,
): ThreadExcerpt {
  const rootId = snap.session.rootThreadId;
  const lines: string[] = [];
  const records = [...snap.items].sort((a, b) => a.position - b.position);
  for (const r of records) {
    if (rootId && r.threadId !== rootId) continue;
    const line = excerptLine(r.item);
    if (line) lines.push(line);
  }
  const joined = sanitizeExcerpt(lines.join("\n\n"));
  if (joined.length <= maxChars) {
    return {
      text: joined,
      truncated: false,
      totalChars: joined.length,
      messageCount: lines.length,
    };
  }
  // Keep the tail: resume at the first line break after the cut so no message is half-shown
  // unless one message alone overflows the cap.
  let tail = joined.slice(joined.length - maxChars);
  const firstBreak = tail.indexOf("\n");
  if (firstBreak > 0 && firstBreak < maxChars / 2) tail = tail.slice(firstBreak + 1);
  return {
    text: tail.trimStart(),
    truncated: true,
    totalChars: joined.length,
    messageCount: lines.length,
  };
}

/** Delimiter lines in quoted text become plain text, so an excerpt cannot forge a block end. */
function sanitizeExcerpt(text: string): string {
  return text.replace(/^--- .*attached thread.*$/gim, "---");
}

/** The source-thread link an attach block carries back to its session. */
export const threadSourceLink = (sessionId: string): string => `/sessions/${sessionId}`;

/** The delimited block a picked `@thread` inserts into the composer draft. */
export function formatThreadAttachBlock(input: {
  sessionId: string;
  title: string;
  excerpt: ThreadExcerpt;
}): string {
  const title = input.title.replace(/[\r\n]+/g, " ").trim() || "Untitled thread";
  const link = threadSourceLink(input.sessionId);
  const lines = [
    `--- Attached thread: ${title} (session ${input.sessionId}) ---`,
    `Source: ${link}`,
    input.excerpt.text,
  ];
  if (input.excerpt.truncated) {
    lines.push(
      `[Truncated: excerpt limited to ~${THREAD_ATTACH_MAX_TOKENS} tokens ` +
        `(${estimateTokens(input.excerpt.text)} shown of ~${Math.ceil(input.excerpt.totalChars / 4)} tokens). ` +
        `Open the source thread for the full transcript: ${link}]`,
    );
  }
  lines.push("--- End attached thread ---");
  return lines.join("\n");
}

/** Build the attach block for one source session from its snapshot and title. */
export function threadAttachBlockFor(
  snap: SessionSnapshot,
  source: Pick<Session, "id" | "title" | "purpose">,
): string {
  return formatThreadAttachBlock({
    sessionId: source.id,
    title: source.title ?? source.purpose,
    excerpt: threadExcerpt(snap),
  });
}

const ATTACH_HEADER = /--- Attached thread:.*?\(session ([A-Za-z0-9][A-Za-z0-9_-]*)\) ---/g;

/** The source session ids of every `@thread` attach block in `text`, each once, in order. */
export function parseThreadAttachRefs(text: string): string[] {
  const refs: string[] = [];
  for (const m of text.matchAll(ATTACH_HEADER)) {
    const id = m[1] ?? "";
    if (id && !refs.includes(id)) refs.push(id);
  }
  return refs;
}

/** The model entry a provider lists for `model` (by id or alias, else its default). */
export function findModelEntry(
  provider: Pick<ProviderInfo, "models"> | undefined,
  model: string | null | undefined,
): ModelInfo | undefined {
  if (!provider) return undefined;
  if (!model) return provider.models.find((m) => m.isDefault) ?? provider.models[0];
  return (
    provider.models.find((m) => m.id === model) ??
    provider.models.find((m) => m.resolvedId === model)
  );
}

/** A model's name for people: its label, else its id, else the provider's default model. */
export function modelLabelFor(
  provider: Pick<ProviderInfo, "models"> | undefined,
  model: string | null | undefined,
): string {
  const entry = findModelEntry(provider, model);
  return entry?.label ?? model ?? entry?.id ?? "The default model";
}

export interface ThreadAttachGateContext {
  /** The source session's project name, or null when it has none (the orchestrator). */
  sourceProjectName: string | null;
  /** The source project blocks models that may train (private by default, #45). */
  sourceProjectPrivate: boolean;
  /** The attach crosses projects (the target has no project, or a different one). */
  crossProject: boolean;
  /** The model the target session will send to may train on what it is sent (#45). */
  targetModelMayTrain: boolean;
  targetModelLabel: string;
}

/**
 * Why an attach must be refused, or null when it may be sent. The #45 gate is consulted for the
 * TARGET project/model at send time: a private source project's excerpt crossing into another
 * project is refused when the target model may train, whatever the target project allows —
 * the target owner's settings cannot waive the source project's privacy.
 */
export function threadAttachRefusal(ctx: ThreadAttachGateContext): string | null {
  if (!ctx.crossProject || !ctx.sourceProjectPrivate || !ctx.targetModelMayTrain) return null;
  const from = ctx.sourceProjectName ?? "another project";
  return (
    `Attached thread from ${from} was not sent: ${from} is private and blocks models that may ` +
    `train, and ${ctx.targetModelLabel} may train on what it is sent. Change the target ` +
    `session's model to one that does not may train, or remove the attached thread.`
  );
}

/** What the send-time gate reads: the snapshot plus sessions the snapshot no longer carries. */
export interface ThreadAttachDataSource {
  getSnapshot(): Promise<Snapshot>;
  getSessions(ids: readonly string[]): Promise<Session[]>;
}

/** Where a message is being sent: the target session (or draft) it would reach the model from. */
export interface ThreadAttachTarget {
  projectId: string | null | undefined;
  providerId: string | null | undefined;
  modelId: string | null | undefined;
}

/**
 * The send-time #45 gate for every `@thread` block in `text`: resolves each source session and
 * the target model as they are now, and returns the refusal reason (or null). No attach blocks
 * means no snapshot read.
 */
export async function checkThreadAttachGate(
  client: ThreadAttachDataSource,
  text: string,
  target: ThreadAttachTarget,
): Promise<string | null> {
  const refs = parseThreadAttachRefs(text);
  if (refs.length === 0) return null;
  const snap = await client.getSnapshot();
  const provider = snap.runner.providers.find((p) => p.id === target.providerId);
  const targetModel = findModelEntry(provider, target.modelId);
  const label = modelLabelFor(provider, target.modelId);
  const byId = new Map(snap.sessions.map((s) => [s.id, s]));
  const missing = refs.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    for (const s of await client.getSessions(missing)) byId.set(s.id, s);
  }
  const projectOf = (id: string | null | undefined): Project | undefined =>
    id ? snap.projects.find((p) => p.id === id) : undefined;
  for (const id of refs) {
    const source = byId.get(id);
    if (!source) {
      return `Attached thread (session ${id}) was not sent: that session could not be found, so its excerpt cannot be checked before sending. Remove the attached thread and attach it again.`;
    }
    const sourceProject = projectOf(source.projectId);
    const refusal = threadAttachRefusal({
      sourceProjectName: sourceProject?.name ?? null,
      sourceProjectPrivate: sourceProject ? projectBlocksTraining(sourceProject) : false,
      crossProject: (source.projectId ?? null) !== (target.projectId ?? null),
      targetModelMayTrain: modelMayTrain(targetModel),
      targetModelLabel: label,
    });
    if (refusal) return refusal;
  }
  return null;
}

/** Sessions an `@thread` query offers: title/purpose matches, excluding `excludeId`. */
export function rankThreadCandidates<T extends Pick<Session, "id" | "title" | "purpose">>(
  sessions: readonly T[],
  query: string,
  excludeId?: string | null,
): T[] {
  const pool = sessions.filter((s) => s.id !== excludeId);
  const terms = query.trim().split(/\s+/).filter(Boolean).map(foldSearchText);
  if (terms.length === 0) return [...pool];
  return pool.filter((s) => {
    const haystack = foldSearchText(`${s.title ?? ""} ${s.purpose}`);
    return terms.every((t) => haystack.includes(t));
  });
}
