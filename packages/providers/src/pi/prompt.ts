import { readFileSync } from "node:fs";
import type { UserInput } from "@codeden/contracts";
import type { PiImageContent } from "./protocol";

/**
 * A message for Pi: images it takes go inline; images it can't take (a text-only model), and
 * files, are named by path so the agent can read them with its own tools instead.
 */
export function promptFor(
  input: UserInput,
  images: boolean,
): { message: string; images: PiImageContent[] } {
  const sent: PiImageContent[] = [];
  const named: string[] = [];
  for (const attachment of input.attachments) {
    if (attachment.type === "file") {
      named.push(attachment.path);
      continue;
    }
    const source = attachment.source;
    if (source.type === "artifact" || source.type === "upload") {
      throw new Error("Artifact attachments must be resolved to a path or base64 before sending");
    }
    if (!images) {
      if (source.type === "path") named.push(source.path);
      else named.push(attachment.name ?? "an attached image");
      continue;
    }
    sent.push({
      type: "image",
      data: source.type === "base64" ? source.data : readFileSync(source.path).toString("base64"),
      mimeType: attachment.mediaType,
    });
  }
  if (!named.length) return { message: input.text, images: sent };
  const list = named.map((path) => `- ${path}`).join("\n");
  return { message: `${input.text}\n\nFiles in this message:\n${list}`, images: sent };
}
