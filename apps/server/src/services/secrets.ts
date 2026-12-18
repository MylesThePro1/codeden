import type { AnySecretKey } from "@codeden/contracts";

/**
 * Secrets in the OS keychain (§6), e.g. an optional ElevenLabs key or a router's API key.
 * Values never go to files, logs or API responses.
 */
export interface SecretStore {
  readonly backend: "keyring" | "memory";
  get(key: AnySecretKey): Promise<string | null>;
  set(key: AnySecretKey, value: string): Promise<void>;
  delete(key: AnySecretKey): Promise<void>;
}

/** In-memory store for tests and machines without a usable keychain. */
export class MemorySecretStore implements SecretStore {
  readonly backend = "memory" as const;
  private readonly values = new Map<AnySecretKey, string>();

  async get(key: AnySecretKey): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async set(key: AnySecretKey, value: string): Promise<void> {
    this.values.set(key, value);
  }
  async delete(key: AnySecretKey): Promise<void> {
    this.values.delete(key);
  }
}

interface KeyringEntry {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deletePassword(): Promise<boolean>;
}
type EntryCtor = new (service: string, account: string) => KeyringEntry;

/** OS keychain through `@napi-rs/keyring` (Credential Manager, Keychain, Secret Service). */
export class KeyringSecretStore implements SecretStore {
  readonly backend = "keyring" as const;

  constructor(
    private readonly Entry: EntryCtor,
    private readonly service = "codeden",
  ) {}

  async get(key: AnySecretKey): Promise<string | null> {
    return new this.Entry(this.service, key).getPassword();
  }
  async set(key: AnySecretKey, value: string): Promise<void> {
    await new this.Entry(this.service, key).setPassword(value);
  }
  async delete(key: AnySecretKey): Promise<void> {
    await new this.Entry(this.service, key).deletePassword();
  }
}

/**
 * The OS keychain when the native module loads, else an in-memory store (secrets then last
 * only until the server stops). Loaded lazily so a missing prebuilt binary never blocks startup.
 */
export async function createSecretStore(log?: (m: string) => void): Promise<SecretStore> {
  try {
    const mod = (await import("@napi-rs/keyring")) as unknown as { AsyncEntry: EntryCtor };
    return new KeyringSecretStore(mod.AsyncEntry);
  } catch (error) {
    log?.(`keychain unavailable, keeping secrets in memory: ${String(error)}`);
    return new MemorySecretStore();
  }
}
