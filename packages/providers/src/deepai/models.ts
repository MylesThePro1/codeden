import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ModelInfo, UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";

/** The app's own cached list; `theosPerRequest` is what a request takes from the daily credits. */
interface Cache {
  version?: string | null;
  auth?: { status: string } | null;
  models: { slug: string; name: string; theosPerRequest?: string; isDefault?: boolean }[];
}

export interface DeepaiState {
  version: string | null;
  signedIn: boolean | null;
  models: ModelInfo[];
}

/** What the app last saved about itself. Only models that cost no credits are offered. */
export async function readDeepaiState(home: string): Promise<DeepaiState> {
  try {
    const cache = JSON.parse(await readFile(join(home, "caches", "deepai.json"), "utf8")) as Cache;
    return {
      version: cache.version ?? null,
      signedIn: cache.auth ? cache.auth.status === "authenticated" : null,
      models: cache.models
        .filter((m) => Number(m.theosPerRequest ?? Number.NaN) === 0)
        .map((m) => ({
          id: m.slug,
          label: m.name,
          efforts: [],
          isDefault: m.isDefault === true,
          free: true,
          dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
        })),
    };
  } catch {
    return { version: null, signedIn: null, models: [] };
  }
}
