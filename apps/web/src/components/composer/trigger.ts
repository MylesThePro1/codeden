/** Composer `@` mention, `#` item and `/` command detection. Pure, so it's easy to test. */

export interface Trigger {
  kind: "mention" | "command" | "thread" | "item";
  /** Text typed after the trigger character. */
  query: string;
  /** Index of the trigger character in the text. */
  start: number;
}

/**
 * Find an active trigger ending at the caret:
 * - `@thread <query>` anywhere after whitespace or at the start (attach another session);
 * - `@query` anywhere after whitespace or at the start;
 * - `#query` at the start or after whitespace (issues and pull requests), never mid-word or
 *   inside a pasted URL;
 * - `/query` only at the very start of the message (commands and skills, including plugin
 *   ones such as `/plugin:command`).
 */
export function detectTrigger(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const thread = /(^|\s)@thread[ \t]+([^\n]*)$/.exec(before);
  if (thread) {
    const query = thread[2] ?? "";
    return { kind: "thread", query, start: caret - query.length - 1 - "thread".length - 1 };
  }
  const mention = /(^|\s)@([\w./\\-]*)$/.exec(before);
  if (mention) {
    const query = mention[2] ?? "";
    return { kind: "mention", query, start: caret - query.length - 1 };
  }
  const item = /(^|\s)#([\w.-]*)$/.exec(before);
  if (item) {
    const query = item[2] ?? "";
    return { kind: "item", query, start: caret - query.length - 1 };
  }
  const command = /^\/([\w:.-]*)$/.exec(before);
  if (command) return { kind: "command", query: command[1] ?? "", start: 0 };
  return null;
}

/** Commands whose name contains `query`, those starting with it first, otherwise in order. */
export function rankCommands<T extends { name: string }>(
  commands: readonly T[],
  query: string,
): T[] {
  const q = query.toLowerCase();
  const matches = commands.filter((c) => c.name.toLowerCase().includes(q));
  const starts = (c: T) => c.name.toLowerCase().startsWith(q);
  return [...matches.filter(starts), ...matches.filter((c) => !starts(c))];
}

/** Replace the trigger with `replacement` and return the new text and caret. */
export function applyTrigger(
  text: string,
  caret: number,
  trigger: Trigger,
  replacement: string,
): { text: string; caret: number } {
  const next = `${text.slice(0, trigger.start)}${replacement} ${text.slice(caret)}`;
  return { text: next, caret: trigger.start + replacement.length + 1 };
}
