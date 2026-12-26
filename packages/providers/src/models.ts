import type { ModelInfo } from "@codeden/contracts";

function copy(m: ModelInfo): ModelInfo {
  return { ...m, efforts: [...m.efforts] };
}

/**
 * An adapter's current model list. It starts from a fallback and is replaced by what the
 * provider reports (model discovery, a running session). Listeners hear about real changes
 * only, so the runner can forward them to the server (§4.3).
 */
export class ModelCatalog {
  private models: ModelInfo[];
  private isChecked = false;
  private readonly listeners = new Set<() => void>();

  constructor(fallback: ModelInfo[]) {
    this.models = fallback.map(copy);
  }

  /** A copy of the current list. */
  list(): ModelInfo[] {
    return this.models.map(copy);
  }

  /** Whether the latest read of the list succeeded (`ProviderInfo.modelsChecked`). */
  checked(): boolean {
    return this.isChecked;
  }

  /** The provider could not be asked: the list stays, but may be out of date. */
  checkFailed(): void {
    if (!this.isChecked) return;
    this.isChecked = false;
    this.notify();
  }

  /** Show a stand-in list: nothing the provider reported. */
  setPlaceholder(models: ModelInfo[]): void {
    this.replace(models, false);
  }

  /** Replace the list with what the provider reported. Returns false (and notifies nobody) when nothing changed. */
  set(models: ModelInfo[]): boolean {
    return this.replace(models, true);
  }

  private replace(models: ModelInfo[], checked: boolean): boolean {
    const same = JSON.stringify(models) === JSON.stringify(this.models);
    if (same && checked === this.isChecked) return false;
    this.isChecked = checked;
    if (!same) this.models = models.map(copy);
    this.notify();
    return true;
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A failing listener must not stop the others or the caller.
      }
    }
  }

  /** Call `listener` after every change. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
