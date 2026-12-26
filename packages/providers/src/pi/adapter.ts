import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import type {
  PreToolGate,
  ProviderAdapter,
  ProviderSession,
  RefreshModelsOptions,
} from "../adapter";
import { executableFingerprint, ModelFreshness } from "../freshness";
import { ModelCatalog } from "../models";
import type { AgentProcesses } from "../util/agent-process";
import { type ResolvedCommand, spawnResolved } from "../util/exec";
import { findExecutable, type LocateOptions } from "../util/locate";
import type { UtilityModel } from "../utility";
import { detectPi, PI_PROVIDER_ID } from "./detect";
import { piEnv } from "./env";
import { writeGateExtension } from "./extension";
import { fallbackPiModels, piModelList } from "./models";
import { PiUtilityModel } from "./one-shot";
import type { PiModel, PiState } from "./protocol";
import { PiRpc } from "./rpc";
import { PiSession } from "./session";

/**
 * Honest flags (Principle 5). Pi has no permission system, so every tool call goes through
 * CodeDen's gate extension (`./extension`) and the session's policy (§11.2): approvals, the
 * read-only level and live autonomy therefore behave as on the ACP agents, refusing edits and
 * writing commands in read-only sessions. Steering, interrupt, compaction on demand and reasoning
 * effort are Pi's own; the role prompt is `--append-system-prompt`, and CodeDen's MCP servers are
 * registered by the gate. Not wired up: questions, subagents, rollback, fork and skills
 * management (Pi loads the user's own skills; CodeDen doesn't switch them), so those stay false.
 *
 * Images follow the selected model: Pi's prompt takes them, and a text-only model gets their paths
 * instead (`promptFor`). Session files live in CodeDen's home, so Pi's own `--resume` list never
 * shows them (`vendorHistory` is unset).
 */
const BASE_CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: true,
  interrupt: true,
  approvals: true,
  preToolHooks: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: true,
  planMode: false,
  reasoningEffort: true,
  mcp: true,
  skills: false,
  liveAutonomy: true,
  readOnly: true,
  compact: true,
  systemPrompt: true,
};

export interface PiAdapterOptions {
  executable?: ResolvedCommand;
  /** Where to look for the CLI (tests); default PATH, then its installer's folder. */
  locate?: LocateOptions;
  /** Max time for a model query or detection. */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/** Pi through its RPC mode (`pi --mode rpc`), one process per session (§7.2). */
export class PiAdapter implements ProviderAdapter {
  readonly id = PI_PROVIDER_ID;
  readonly displayName = "Pi";
  private readonly catalog = new ModelCatalog(fallbackPiModels());
  private readonly freshness = new ModelFreshness();
  private found: { command: ResolvedCommand; version: string | null } | undefined;
  private probing: Promise<void> | undefined;
  private utility: PiUtilityModel | undefined;

  constructor(private readonly options: PiAdapterOptions = {}) {}

  /** The CLI to run: a given copy, the one detection found, else one looked up now. */
  private async executable(): Promise<{ command: ResolvedCommand; version: string | null }> {
    if (this.options.executable) return { command: this.options.executable, version: null };
    if (this.found) return this.found;
    const lookup = await findExecutable("pi", {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      ...this.options.locate,
    });
    if (!lookup.command) throw new Error("Pi is not installed (no `pi` on PATH)");
    this.found = { command: lookup.command, version: lookup.version };
    return this.found;
  }

  async detect(): Promise<ProviderStatus> {
    // A reinstall or an uninstall since the last detection: look again.
    this.found = undefined;
    return detectPi({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      ...(this.options.locate ? { locate: this.options.locate } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
  }

  capabilities(): ProviderCapabilities {
    return { ...BASE_CAPABILITIES };
  }

  models(): ModelInfo[] {
    return this.catalog.list();
  }

  modelsChecked(): boolean {
    return this.catalog.checked();
  }

  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  /** Ask Pi for its account's models with a short-lived process: no session, no model call. */
  async refreshModels(opts: RefreshModelsOptions = {}): Promise<void> {
    let exe: ResolvedCommand;
    try {
      exe = (await this.executable()).command;
    } catch {
      this.catalog.checkFailed();
      return;
    }
    if (
      opts.maxAgeMs !== undefined &&
      !this.probing &&
      this.freshness.isFresh(executableFingerprint(exe), opts.maxAgeMs)
    ) {
      return;
    }
    this.probing ??= this.queryModels(exe).finally(() => {
      this.probing = undefined;
    });
    await this.probing;
  }

  /** `get_state` + `get_available_models` on a process that never runs a turn, then closed. */
  private async queryModels(exe: ResolvedCommand): Promise<void> {
    const timeoutMs = this.options.probeTimeoutMs ?? 60_000;
    const child = spawnResolved(exe, ["--mode", "rpc", "--no-session", "--no-approve"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: piEnv(),
    });
    const rpc = new PiRpc(child, { onRecord: () => undefined, onExit: () => undefined }, "Pi");
    let timer: NodeJS.Timeout | undefined;
    try {
      const query = (async () => {
        const state = await rpc.request<PiState>({ type: "get_state" });
        const data = await rpc.request<{ models?: PiModel[] }>({ type: "get_available_models" });
        const models = (data?.models ?? []).filter((m) => m?.id && m?.provider);
        if (models.length) {
          this.catalog.set(piModelList(models, state?.model));
          this.freshness.confirm(executableFingerprint(exe));
        }
      })();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Pi did not answer in time")), timeoutMs);
        timer.unref?.();
      });
      await Promise.race([query, timeout]);
    } catch {
      // Keep the last good list (or the fallback): a refresh never throws.
      this.catalog.checkFailed();
    } finally {
      clearTimeout(timer);
      await rpc.close();
    }
  }

  utilityModel(): UtilityModel {
    this.utility ??= new PiUtilityModel(async () => (await this.executable()).command);
    return this.utility;
  }

  async openSession(
    opts: SessionOptions,
    processes?: AgentProcesses,
    ctx?: { preTool?: PreToolGate },
  ): Promise<ProviderSession> {
    const { command } = await this.executable();
    // CodeDen's home holds this session's files and the gate, so the user's Pi list stays theirs.
    const home = opts.codedenHome ?? path.join(tmpdir(), "codeden-pi");
    const session = new PiSession(opts, {
      executable: command,
      ...(processes ? { processes } : {}),
      ...(ctx?.preTool ? { preTool: ctx.preTool } : {}),
      extensionPath: gateExtensionPath(),
      sessionDir: path.join(home, "pi", "sessions"),
      systemPrompt: () => opts.systemPrompt,
      contextWindow: (model) => {
        const list = this.catalog.list();
        const id = model ?? list.find((m) => m.isDefault)?.id;
        return list.find((m) => m.id === id)?.contextWindow;
      },
      ...(this.options.startTimeoutMs ? { startTimeoutMs: this.options.startTimeoutMs } : {}),
      ...(this.options.interruptTimeoutMs
        ? { interruptTimeoutMs: this.options.interruptTimeoutMs }
        : {}),
    });
    try {
      await session.start();
    } catch (error) {
      await session.close();
      throw error;
    }
    // A session reports the account's models and its own, which keeps the picker current.
    const models = session.models();
    if (models.length) {
      this.catalog.set(piModelList(models, session.currentModel()));
      this.freshness.confirm(executableFingerprint(command));
    }
    return session;
  }
}

let gateExtension: string | undefined;

/** A private folder holding the gate extension, written once per process and removed on exit. */
function gateExtensionPath(): string {
  if (gateExtension) return gateExtension;
  const dir = mkdtempSync(path.join(tmpdir(), "codeden-pi-gate-"));
  const file = writeGateExtension(dir);
  process.once("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: a leftover temp folder is harmless.
    }
  });
  gateExtension = file;
  return file;
}
