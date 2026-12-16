import type { DelegateRecord, DelegateTaskRequest, Session, Usage } from "@codeden/contracts";

const ENTRY_CLIP = 6_000;

/** Clip keeping both ends: a result's head names the outcome, its tail holds the detail. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 20) / 2);
  return `${text.slice(0, half)}\n...[truncated]...\n${text.slice(-half)}`;
}

/** The first non-empty line of `text`, clipped to `max` characters. */
export function firstLine(text: string, max: number): string {
  const line =
    text
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

/** A delegate child's opening brief: goal and context, its preset's shape, and the schema rule. */
export function delegateBrief(parentId: string, input: DelegateTaskRequest): string {
  const lines = [
    `You were delegated a task by another agent session (${parentId}). Do the work, then call \`finish\`: its summary is the result the parent asked for, and CodeDen returns it to the parent as one grouped message. Do not ask the parent questions; approvals and questions wait in the user's inbox, and neither you nor the parent can approve them.`,
    "",
    `Goal: ${input.goal}`,
  ];
  if (input.context) lines.push("", `Context:\n${input.context}`);
  if (input.preset === "architect") {
    lines.push(
      "",
      "Preset architect: explore and read, then propose a concrete plan (files, steps, risks). Do not edit files, commit or push.",
    );
  } else if (input.preset === "editor") {
    lines.push(
      "",
      "Preset editor: implement the goal in the working directory, following the context (usually an architect's plan). Run the project's checks when they exist.",
    );
  } else if (input.preset === "review") {
    lines.push(
      "",
      "Preset review: review the current changes in this directory and report findings by severity, with file references. Do not edit files.",
    );
  }
  if (input.outputSchema !== undefined) {
    lines.push(
      "",
      `Your result must be exactly one JSON value matching this schema, with no prose around it:\n${JSON.stringify(input.outputSchema)}`,
      "Put that JSON in your `finish` summary and end your turn with the same JSON. If it does not match, CodeDen sends one correction message; after that your raw result is kept and flagged.",
    );
  }
  lines.push(
    "",
    "Do not open a pull request unless the goal asks for one; a result in a copied worktree names its branch in the grouped message.",
  );
  return lines.join("\n");
}

/** The one correction turn's message: errors, the raw result, and the schema to match. */
export function correctionText(schema: unknown, errors: string[], raw: string): string {
  return [
    "Your delegated result did not match the required output schema. This is the one correction turn CodeDen allows; after it, your raw result is kept and flagged schema_valid: false.",
    "",
    `Validation errors: ${errors.join("; ")}`,
    "",
    `Previous result:\n${clipText(raw, 4_000)}`,
    "",
    `Reply with corrected JSON only, matching this schema, with no prose around it:\n${JSON.stringify(schema)}`,
  ].join("\n");
}

/**
 * The one grouped message for a batch of reported children, with each child's ledger usage.
 * `partial` marks a batch flushed before its declared size reported (a member could not
 * start, or the group was over-filled and this is the remainder): successes are still
 * reported, never stranded waiting for members that will not come.
 */
export function groupText(
  group: string,
  done: Array<{ session: Session; record: DelegateRecord }>,
  usageOf: (sessionId: string) => Usage | null,
  partial?: { reported: number; expected: number } | null,
): string {
  const named = done[0]?.record.group !== done[0]?.record.id;
  const heading = named
    ? partial
      ? `Delegate results (group "${group}", ${partial.reported} of ${partial.expected} reported, partial):`
      : `Delegate results (group "${group}", ${done.length} child${done.length === 1 ? "" : "ren"} reported):`
    : "Delegate result:";
  const blocks = done.map(({ session, record }, index) => {
    const lines = [
      `${index + 1}. [child ${session.id}] ${session.provider}${session.model ? `/${session.model}` : ""} — ${firstLine(record.goal, 200)}`,
    ];
    if (record.preset) lines.push(`preset: ${record.preset}`);
    if (session.branch) lines.push(`branch: ${session.branch}`);
    if (record.outputSchema !== undefined) {
      lines.push(`schema_valid: ${record.schemaValid ? "true" : "false"}`);
      if (!record.schemaValid && record.schemaErrors?.length) {
        lines.push(`schema errors: ${record.schemaErrors.join("; ")}`);
      }
    }
    const usage = usageOf(session.id);
    if (usage) {
      const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
      lines.push(
        `usage: ${tokens} tokens${usage.costUsd ? `, $${usage.costUsd.toFixed(4)}` : ""} (counted in the project ledger)`,
      );
    }
    lines.push(clipText(record.resultText?.trim() || "(no result text)", ENTRY_CLIP));
    return lines.join("\n");
  });
  return [heading, "", ...blocks].join("\n");
}
