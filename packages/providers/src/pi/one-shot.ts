import { tmpdir } from "node:os";
import { killTree, type ResolvedCommand, spawnResolved } from "../util/exec";
import { DEFAULT_MODEL_ID, explicitModel } from "../util/model";
import { type OneShotRequest, oneShotSignal, type UtilityModel } from "../utility";
import { PI_PROVIDER_ID } from "./detect";
import { piEnv } from "./env";
import { splitModelId } from "./models";

/** Text in, text out: nothing of the user's Pi setup, and nothing that could act, is loaded. */
const ISOLATED_ARGS = [
  "--print",
  "--no-session",
  "--no-tools",
  "--no-mcp",
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
];

/** One-shot Pi call for the utility model: `pi --print` with no tools and no session. */
export class PiUtilityModel implements UtilityModel {
  readonly providerId = PI_PROVIDER_ID;
  /** Pi's own configured model: its catalog names no small one. */
  readonly defaultModel = DEFAULT_MODEL_ID;

  constructor(private readonly resolveExecutable: () => Promise<ResolvedCommand>) {}

  async runOneShot(request: OneShotRequest): Promise<string> {
    const { signal, dispose } = oneShotSignal(request);
    try {
      const exe = await this.resolveExecutable();
      if (signal.aborted) throw abortError(signal);
      return await run(exe, request, signal);
    } finally {
      dispose();
    }
  }
}

function run(exe: ResolvedCommand, request: OneShotRequest, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawnResolved(exe, args(request), {
      cwd: tmpdir(),
      env: piEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const onAbort = () => {
      killTree(child);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`Pi utility model failed: ${stderr.trim() || `exit code ${code}`}`));
    });
    // Over stdin: a prompt can be longer than a Windows command line, and may start with a dash.
    child.stdin?.on("error", () => {});
    child.stdin?.end(request.prompt);
  });
}

function args(request: OneShotRequest): string[] {
  const list = [...ISOLATED_ARGS];
  const model = explicitModel(request.model);
  if (model) {
    const { provider, modelId } = splitModelId(model);
    if (provider) list.push("--provider", provider);
    list.push("--model", modelId);
  }
  if (request.system) list.push("--system-prompt", request.system);
  return list;
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Aborted");
}
