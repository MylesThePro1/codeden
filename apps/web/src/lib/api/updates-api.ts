import {
  CODEDEN_VERSION,
  HealthResponse,
  type ReleaseEntry,
  ReleaseNotes,
  releaseRange,
  type UpdateInstallRequest,
  UpdateStatus,
} from "@codeden/contracts";
import type { Fetcher } from "./http";

/** One-click self-update (§16): install, restart, roll back, release notes. */
export interface UpdatesApi {
  /** Install `version` (default: the latest) and restart into it unless `restart` is false. */
  install(req?: UpdateInstallRequest): Promise<UpdateStatus>;
  /** Restart into the installed version waiting for it. */
  restart(): Promise<UpdateStatus>;
  /** Go back to the previous version (restarts). */
  rollback(): Promise<UpdateStatus>;
  notes(version: string): Promise<ReleaseNotes>;
  /** The version answering `/api/health`, or null while the server is down (restarting). */
  serverVersion(): Promise<string | null>;
}

export function httpUpdatesApi(http: Fetcher, origin: string): UpdatesApi {
  const parse = (v: unknown) => UpdateStatus.parse(v);
  return {
    install: (req = {}) => http.post("/updates/install", req, parse),
    restart: () => http.post("/updates/restart", {}, parse),
    rollback: () => http.post("/updates/rollback", {}, parse),
    notes: (version) =>
      http.get(`/updates/notes?version=${encodeURIComponent(version)}`, (v) =>
        ReleaseNotes.parse(v),
      ),
    async serverVersion() {
      try {
        const res = await fetch(`${origin}/api/health`, { cache: "no-store" });
        const health = HealthResponse.safeParse(await res.json());
        return health.success ? health.data.version : null;
      } catch {
        return null;
      }
    },
  };
}

const CHANGELOG_URL = "https://github.com/MylesThePro1/codeden/blob/main/CHANGELOG.md";

/** Mock releases around the running version, to show a multi-release "What's new". */
function mockReleases(): ReleaseEntry[] {
  const [major = 0, minor = 0, patch = 0] = CODEDEN_VERSION.split(".").map((n) => Number(n) || 0);
  return [
    {
      version: `${major}.${minor}.${patch + 1}`,
      date: "2026-12-18",
      body: "### Added\n\n- **Mock newest release.** The list starts here.",
    },
    {
      version: `${major}.${minor}.${patch}-mine.1`,
      date: "2026-12-15",
      body: "### Fixed\n\n- **Mock fork release.** A `mine.N` build sorts after its plain base.",
    },
    {
      version: `${major}.${minor}.${patch}`,
      date: "2026-12-13",
      body: "### Changed\n\n- **Mock running release.** This one is not listed.",
    },
  ];
}

/** The mock client is always up to date and running from source. */
export function mockUpdatesApi(): UpdatesApi {
  const unavailable = () =>
    Promise.reject(new Error("You're running CodeDen from source: pull and rebuild to update."));
  return {
    install: unavailable,
    restart: unavailable,
    rollback: unavailable,
    notes: async (version) => {
      const releases = releaseRange(mockReleases(), CODEDEN_VERSION, version);
      if (releases.length > 0) return { version, body: null, url: CHANGELOG_URL, releases };
      const own = mockReleases().find((release) => release.version === version);
      return {
        version,
        body: own?.body ?? `### What's new in ${version}\n\n- Mock release notes.`,
        url: `https://github.com/MylesThePro1/codeden/releases/tag/v${version}`,
      };
    },
    serverVersion: async () => CODEDEN_VERSION,
  };
}
