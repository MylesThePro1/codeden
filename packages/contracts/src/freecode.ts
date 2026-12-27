import { z } from "zod";

/**
 * Facts about the freecode agent that cross a boundary. The runner's freecode adapter embeds
 * `freecodeStartPrompt` in its "not listening" guidance, and the Settings page copies the same
 * text for the user, so the message is written once here and both read it from here.
 */

/**
 * The skill file in the user's home that freecode reads to answer CodeDen chats. Named by its
 * path: freecode does not always find a personal skill by name. It must match the skill the
 * runner installs (`FREECODE_SKILL` in the providers package).
 */
export const FREECODE_SKILL_FILE = "~/.freecode/skills/codeden-chat/SKILL.md";

/** The freecode model a listening chat names unless the user picks another one. */
export const FREECODE_DEFAULT_MODEL = "deepseek";

/**
 * The exact text the user sends in a freecode chat to make it listen to CodeDen as `modelId`.
 * The user pastes it into the chat and nothing else; freecode then waits for CodeDen's messages.
 */
export function freecodeStartPrompt(modelId: string): string {
  return `Read the file ${FREECODE_SKILL_FILE} and follow it: listen to CodeDen as ${modelId}, and keep waiting for messages until I stop you.`;
}

/**
 * How CodeDen talks to the freecode desktop app. `mailbox` is the older skill-based way;
 * `ui` drives the app's own chat window through Windows UI Automation. Kept as a choice
 * until the new way is proven.
 */
export const FreecodeTransport = z.enum(["mailbox", "ui"]);
export type FreecodeTransport = z.infer<typeof FreecodeTransport>;
export const DEFAULT_FREECODE_TRANSPORT: FreecodeTransport = "mailbox";
