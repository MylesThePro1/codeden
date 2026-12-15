import type { ModelTraining, Project, ProviderInfo } from "@codeden/contracts";
import { projectBlocksTraining } from "@codeden/contracts";

/** Hard cap on the excerpt inserted by `@thread`, in characters (~tokens). */
export const THREAD_EXCERPT_CHAR_CAP = 2000;

export interface BoundedExcerpt {
  excerpt: string;
  truncated: boolean;
}

/** Trim a source transcript into a bounded excerpt, never a full dump. */
export function boundedExcerpt(text: string, cap = THREAD_EXCERPT_CHAR_CAP): BoundedExcerpt {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= cap) return { excerpt: normalized, truncated: false };
  return { excerpt: `${normalized.slice(0, cap).trimEnd()}… (truncated)`, truncated: true };
}

/** Format an attached thread as a bounded excerpt plus a link back to the source. */
export function threadAttachBlock(
  sourceSessionId: string,
  sourceTitle: string | null | undefined,
  excerpt: string,
  truncated: boolean,
): string {
  const title = sourceTitle?.trim() || "Session";
  const lines = [
    `@thread:${sourceSessionId} — ${title}`,
    "",
    excerpt,
    "",
    `Source thread: ${sourceSessionId}`,
  ];
  if (truncated) lines.push("(Excerpt truncated to fit context.)");
  return lines.join("\n");
}

/** Training label of the target model; unknown when not listed. */
export function threadAttachTraining(
  provider: ProviderInfo | undefined,
  model: string | null | undefined,
): ModelTraining {
  return (provider as { models?: { id: string; dataPolicy?: { training?: ModelTraining } }[] } | undefined)?.models?.find(
    (m) => m.id === (model ?? null),
  )?.dataPolicy?.training ?? "unknown";
}

/**
 * Whether attaching a (possibly private) source transcript into the target session is allowed.
 * Stricter than #45: a blocking target project refuses `may-train` AND `unknown` labels.
 */
export function threadAttachAllowed(
  targetProject: Pick<Project, "blockTrainingModels"> | null | undefined,
  providerOrTraining: ProviderInfo | ModelTraining | null | undefined,
  model?: string | null,
): boolean {
  const training: ModelTraining =
    typeof providerOrTraining === "string"
      ? (providerOrTraining as ModelTraining)
      : threadAttachTraining(providerOrTraining as ProviderInfo | undefined, model);
  if (!targetProject || !projectBlocksTraining(targetProject as Project)) return true;
  return training === "no-train";
}

/** Reason shown when an attach is refused by policy. */
export function threadAttachRefusalReason(
  targetProjectName: string | null | undefined,
  modelName: string,
): string {
  return `${modelName} may train on what it is sent, or its data use is unknown, and ${targetProjectName ?? "this project"} blocks models that may train. Choose a no-train model, or allow it for this project in Settings → General → "Block models that may train".`;
}