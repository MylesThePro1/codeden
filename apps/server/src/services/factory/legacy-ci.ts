import type { FactoryItem } from "@codeden/contracts";

/** Older builds stopped an open PR solely because the repository had no workflows.
 * Only that specific failure is obsolete. Other stuck work still needs a decision. */
export function legacyCiWait(item: FactoryItem): boolean {
  return (
    item.stage === "failed" &&
    item.failureKind === "stuck" &&
    item.source !== "revert" &&
    item.pr?.state === "open" &&
    item.reason?.startsWith("CI can never run on this repository:") === true
  );
}

/** Before the first active tick, show the pending recovery without changing saved history. */
export function pendingCiRecheck(item: FactoryItem): FactoryItem {
  if (!legacyCiWait(item)) return item;
  const note = "CodeDen will recheck this pull request when the factory runs.";
  return {
    ...item,
    failureKind: "infrastructure",
    reason: null,
    note,
    checks: item.checks.map((c) =>
      c.name === "ci" ? { ...c, state: "pending", detail: note } : c,
    ),
  };
}
