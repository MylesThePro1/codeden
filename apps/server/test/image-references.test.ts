import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@codeden/contracts";
import { type ImageEngine, ImageEngineRegistry } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { ArtifactService } from "../src/services/artifacts";
import { ServiceError } from "../src/services/errors";
import { ImageService } from "../src/services/images/image-service";
import { SessionRepo } from "../src/services/sessions/repo";
import { SettingsStore } from "../src/settings-store";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

let dir: string;
let database: Database;
let artifacts: ArtifactService;
let images: ImageService;
/** Reference paths the fake engine was handed. */
let references: string[];

const session = (id: string, cwd: string, projectId: string | null): Session => ({
  ...sampleSession,
  id,
  cwd,
  projectId,
  scope: { projectId },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-image-refs-"));
  const work = join(dir, "work");
  for (const id of ["s1", "s2"]) mkdirSync(join(work, id), { recursive: true });
  database = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(database.db);
  store.append([
    {
      type: "session.created",
      sessionId: "s1",
      payload: { session: session("s1", join(work, "s1"), "p1") },
    },
    {
      type: "session.created",
      sessionId: "s2",
      payload: { session: session("s2", join(work, "s2"), "p2") },
    },
  ]);
  artifacts = new ArtifactService(database.db, store, join(dir, "artifacts"));
  references = [];
  const engine: ImageEngine = {
    id: "openai",
    label: "Fake",
    capabilities: { referenceImages: true, exactSize: true, requiresApiKey: false },
    defaultModel: "fake",
    detect: async () => ({ available: true }),
    generate: async (request) => {
      references.push(...(request.referenceImages ?? []));
      mkdirSync(request.outputDir, { recursive: true });
      const file = join(request.outputDir, `${request.fileStem ?? "image"}.png`);
      writeFileSync(file, PNG);
      return { files: [file], engine: "openai", model: "fake" };
    },
  };
  images = new ImageService({
    registry: new ImageEngineRegistry([engine]),
    settings: new SettingsStore(join(dir, "settings.json")),
    artifacts,
    repo: new SessionRepo(database.db, store),
    usageFile: join(dir, "image-usage.json"),
    generatedDir: join(dir, "generated"),
  });
  // The artifacts folder lives outside the temp folder in a real install; a test's temp
  // root would otherwise forgive it, whichever folder is checked.
  const notTemp = join(dir, "not-temp");
  mkdirSync(notTemp);
  vi.stubEnv("TEMP", notTemp);
  vi.stubEnv("TMP", notTemp);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  database.close();
  await removeTree(dir);
});

/** A stored artifact, for one session or (`null`) a project's shared folder. */
const stored = (sessionId: string | null, projectId: string | null = null) =>
  artifacts.save({
    bytes: PNG,
    name: "ref.png",
    mediaType: "image/png",
    kind: "image",
    sessionId,
    projectId,
  });

const generate = (referenceImages: string[], sessionId = "s1") =>
  images.generate({ sessionId, role: "agent", prompt: "edit it", referenceImages });

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ServiceError ? error.code : String(error)),
  );

describe("generate_image reference images", () => {
  it("refuses another session's stored artifact", async () => {
    const other = stored("s2");
    expect(await failure(generate([artifacts.filePath(other)]))).toBe("reference_outside");
  });

  it("accepts the session's own stored artifacts", async () => {
    const mine = stored("s1");
    const result = await generate([artifacts.filePath(mine)]);
    expect(references).toEqual([realpathSync(artifacts.filePath(mine))]);
    expect(result.images).toHaveLength(1);
  });

  it("accepts a shared artifact of the session's project only", async () => {
    const shared = stored(null, "p1");
    await generate([artifacts.filePath(shared)]);
    expect(references).toEqual([realpathSync(artifacts.filePath(shared))]);

    const foreign = stored(null, "p2");
    expect(await failure(generate([artifacts.filePath(foreign)]))).toBe("reference_outside");
  });
});
