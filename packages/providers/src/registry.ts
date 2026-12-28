import type { ProviderInfo, ProviderStatus } from "@codeden/contracts";
import { type ProviderAdapter, providerInfo, type RefreshModelsOptions } from "./adapter";
import { AntigravityAdapter } from "./antigravity/adapter";
import { CapyAdapter } from "./capy/adapter";
import { ClaudeAdapter } from "./claude/adapter";
import { CodexAdapter } from "./codex/adapter";
import { CursorAdapter } from "./cursor/adapter";
import { DeepaiAdapter } from "./deepai/adapter";
import { FreebuffAdapter } from "./freebuff/adapter";
import { FreecodeAdapter } from "./freecode/adapter";
import { FxAdapter } from "./fx/adapter";
import { GrokAdapter } from "./grok/adapter";
import { KiroAdapter } from "./kiro/adapter";
import { OpenCodeAdapter } from "./opencode/adapter";
import { PiAdapter } from "./pi/adapter";
import type { PtyModule } from "./util/pty";

/** The set of adapters a runner has loaded, keyed by id. */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly listeners = new Set<() => void>();
  private readonly lastGood = new Map<string, ProviderStatus>();

  constructor(adapters: ProviderAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: ProviderAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`Provider "${adapter.id}" is already registered`);
    }
    this.adapters.set(adapter.id, adapter);
    adapter.onModelsChanged?.(() => this.notify());
    this.notify();
  }

  /** Remove a provider (a user's ACP agent that was deleted); true when one was there. */
  unregister(id: string): boolean {
    const removed = this.adapters.delete(id);
    if (removed) this.notify();
    return removed;
  }

  /** Announce that a provider's own description changed (an ACP agent was updated in place). */
  touch(): void {
    this.notify();
  }

  get(id: string): ProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  list(): ProviderAdapter[] {
    return [...this.adapters.values()];
  }

  /**
   * `adapter.detect()`, except that a check that timed out keeps what the last finished one
   * found (version, login, support) and only adds why it could not be confirmed now.
   */
  async detect(adapter: ProviderAdapter): Promise<ProviderStatus> {
    const status = await adapter.detect();
    // Every adapter reports a copy whose `--version` timed out as installed with no version.
    const unfinished =
      status.incomplete === true ||
      (status.installed &&
        status.version === null &&
        !status.supported &&
        status.issues.some((i) => i.code === "detect_failed"));
    if (!unfinished) {
      this.lastGood.set(adapter.id, status);
      return status;
    }
    const last = this.lastGood.get(adapter.id);
    if (!last?.installed) return { ...status, incomplete: true };
    return {
      ...last,
      incomplete: true,
      issues: [...last.issues, ...status.issues],
      checkedAt: status.checkedAt,
    };
  }

  /**
   * Ask again, soon and then less often, while a provider's model list could not be read (the
   * computer was busy at start). Returns the stop function.
   */
  retryUncheckedModels(
    delaysMs: readonly number[] = [15_000, 30_000, 60_000, 300_000],
  ): () => void {
    let attempt = 0;
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    const schedule = () => {
      if (stopped) return;
      timer = setTimeout(run, delaysMs[Math.min(attempt, delaysMs.length - 1)]);
      timer.unref();
    };
    const run = async () => {
      const ids = this.list()
        .filter((a) => a.modelsChecked?.() === false)
        .map((a) => a.id);
      attempt = ids.length > 0 ? attempt + 1 : 0;
      if (ids.length > 0) await this.refreshModels(ids);
      schedule();
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  info(): ProviderInfo[] {
    return this.list().map(providerInfo);
  }

  /**
   * Refresh the model lists of all adapters (or those in `ids`) that support it. Never throws;
   * changes reach `onChange` listeners. `opts.maxAgeMs` skips adapters whose list is recent.
   */
  async refreshModels(ids?: readonly string[], opts?: RefreshModelsOptions): Promise<void> {
    const adapters = ids ? this.list().filter((a) => ids.includes(a.id)) : this.list();
    await Promise.all(adapters.map((a) => a.refreshModels?.(opts).catch(() => undefined)));
  }

  /** Call `listener` whenever `info()` changes (a provider's models). Returns unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // One failing listener must not stop the others.
      }
    }
  }
}

/** Fresh instances of the built-in real providers (Claude Code, Codex, OpenCode, Cursor, Antigravity CLI, fx, Kiro CLI, Pi, Grok Build, freecode, DeepAI Code, Freebuff). */
export function builtinProviders(deps: { pty?: () => PtyModule | null } = {}): ProviderAdapter[] {
  return [
    new ClaudeAdapter(),
    new CodexAdapter(),
    new OpenCodeAdapter(),
    new CursorAdapter(),
    new AntigravityAdapter(),
    new CapyAdapter(),
    new FxAdapter(),
    new KiroAdapter(),
    new PiAdapter(),
    new GrokAdapter(),
    new FreecodeAdapter(),
    new DeepaiAdapter(deps.pty ? { pty: deps.pty } : {}),
    new FreebuffAdapter(deps.pty ? { pty: deps.pty } : {}),
  ];
}

let defaultRegistry: ProviderRegistry | undefined;

/** Process-wide registry of the built-in providers, created on first use. */
export function defaultProviderRegistry(): ProviderRegistry {
  defaultRegistry ??= new ProviderRegistry(builtinProviders());
  return defaultRegistry;
}

/** A built-in provider by id (`claude`, `codex`, `opencode`, `cursor`, `antigravity`, `fx`, `kiro`, `pi`, `grok`, `freecode`, `deepai`, `freebuff`). */
export function getProvider(id: string): ProviderAdapter | undefined {
  return defaultProviderRegistry().get(id);
}

/** All built-in providers. Check `detect()` for which are installed and logged in. */
export function listProviders(): ProviderAdapter[] {
  return defaultProviderRegistry().list();
}
