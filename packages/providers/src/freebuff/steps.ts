import type { Item } from "@codeden/contracts";
import { type ToolState, toolCallItem } from "../opencode/items";

export interface FreebuffStep {
  /** The same for a step while it runs and when it ends. */
  key: string;
  done: boolean;
  item: Item;
}

export interface FreebuffPart {
  kind?: string;
  id?: string;
  text?: unknown;
  toolName?: unknown;
  input?: Record<string, unknown>;
  output?: unknown;
  status?: string;
  exitCode?: unknown;
}

/** Freebuff's tool names, as the ones CodeDen already knows how to show. */
const TOOLS: Readonly<Record<string, string>> = {
  run_terminal_command: "shell",
  read_files: "read",
  read_file: "read",
  write_file: "write",
  str_replace: "edit",
  code_search: "grep",
  glob: "glob",
  web_search: "websearch",
  read_url: "webfetch",
};

const count = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;

/** Turns the parts of Freebuff's answers into steps, each given out once per state. */
export class FreebuffSteps {
  private readonly seen = new Map<string, string>();

  constructor(private readonly cwd: string) {}

  take(answers: { key: string; parts: FreebuffPart[] }[], over: boolean): FreebuffStep[] {
    const steps: FreebuffStep[] = [];
    for (const [a, { key, parts }] of answers.entries()) {
      for (const [i, part] of parts.entries()) {
        const last = a === answers.length - 1 && i === parts.length - 1;
        const step = this.step(`${key}:${part.id ?? i}`, part, over || !last, over);
        if (!step) continue;
        const state = step.done ? "done" : "running";
        if (this.seen.get(step.key) === state) continue;
        this.seen.set(step.key, state);
        steps.push(step);
      }
    }
    return steps;
  }

  /** `written`: the agent moved on from this part. `over`: its whole turn ended. */
  private step(
    key: string,
    part: FreebuffPart,
    written: boolean,
    over: boolean,
  ): FreebuffStep | undefined {
    if (part.kind === "text" || part.kind === "reasoning") {
      const text = typeof part.text === "string" ? part.text.trim() : "";
      if (!text || !written) return undefined;
      const kind = part.kind === "text" ? "assistant_message" : "reasoning";
      return { key, done: true, item: { id: key, kind, status: "completed", text } };
    }
    if (part.kind !== "tool" || typeof part.toolName !== "string") return undefined;
    const input = part.input ?? {};
    const failed = part.status === "failure" || part.status === "error";
    const done = part.status !== undefined || over;
    const output = typeof part.output === "string" ? part.output : undefined;
    const exit = count(part.exitCode);
    const paths = Array.isArray(input.paths) ? input.paths : [];
    const path = input.path ?? paths[0];
    const state: ToolState = {
      id: key,
      name: TOOLS[part.toolName] ?? part.toolName,
      input: { ...input, ...(typeof path === "string" ? { path } : {}) },
      status: failed ? "failed" : done ? "completed" : "in_progress",
      ...(output ? { output } : {}),
      ...(exit !== undefined ? { metadata: { exit } } : {}),
    };
    const item = toolCallItem(state, { cwd: this.cwd, mcpServers: [] });
    return item ? { key, done, item } : undefined;
  }
}
