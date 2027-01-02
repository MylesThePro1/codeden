import {
  type AndroidToolchainReport,
  type ClaudeSdkStatus,
  CliTool,
  type CliUpdateStatus,
  CODEDEN_VERSION,
  type DiffResult,
  type GameEngineDetection,
  type GameToolchainReport,
  type GitStashEntry,
  type GpuProbe,
  type IosToolchainReport,
  type LinuxToolchainReport,
  type MinecraftToolchainReport,
  READ_ALOUD_SUMMARY_MAX_CHARS,
  type SetupStatus,
  type SystemUsage,
  speechExcerpt,
} from "@codeden/contracts";
import { mockChatBridgeApi } from "../chat-bridge-api";
import type { CodeDenClient } from "../client";
import { mockAuthApi, mockNetworkApi } from "../network-api";
import { mockPhoneNotificationsApi } from "../phone-notifications-api";
import { mockRemoteAgentsApi } from "../remote-agents-api";
import { mockUpdatesApi } from "../updates-api";
import { mockTerminal } from "./channels";
import {
  ciFailureShot,
  contrastComparison,
  generatedIllustration,
  storefrontFrame,
} from "./fixtures/images";
import { listDir, setupChecks } from "./fixtures/ops";
import {
  allPaths,
  fileContents,
  fileTree,
  sessionDiffs,
  slashCommands,
} from "./fixtures/workbench";
import type { MockWorld } from "./world";

const delay = <T>(value: T, ms = 120): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** Same separator style as the path the mock fixtures use. */
const joinPath = (parent: string, name: string): string => {
  const sep = parent.includes("\\") ? "\\" : "/";
  return `${parent.replace(/[\\/]$/, "")}${sep}${name}`;
};

/** One demo stash for the workbench git bar's Stashes list. */
const demoStash = (): GitStashEntry => ({
  index: 0,
  sha: "9f2c4b7e01a6d8f3c5b2a1d0e9f8c7b6a5d4e3f2",
  message: "On codeden/fix-checkout-flake: WIP before the checkout retry",
  createdAt: new Date(Date.now() - 14 * 60_000).toISOString(),
});

/** Providers whose (mock) history was hidden in this page load. */
const hiddenHistory = new Set<string>();

/**
 * Open the mock UI with `?mock-update` to see the update banner and Settings > About as a
 * packaged install with a newer release out (read once per page load, so it survives navigation).
 */
const mockUpdate =
  typeof window !== "undefined" && /[?&]mock-update\b/.test(window.location.search);
const [major = 0, minor = 0, patch = 0] = CODEDEN_VERSION.split(".").map((n) => Number(n) || 0);

const artifacts: Record<string, () => string> = {
  "art-storefront": () => storefrontFrame(1, "http://localhost:5173/products"),
  "art-ci-shot": ciFailureShot,
  "art-contrast": contrastComparison,
  "art-hero": () => generatedIllustration(1),
};

type WorkbenchApi = Pick<
  CodeDenClient,
  | "getSetupStatus"
  | "getMinecraftToolchain"
  | "getIosToolchain"
  | "getLinuxToolchain"
  | "getAndroidToolchain"
  | "getGameToolchain"
  | "getCliUpdates"
  | "installCliUpdate"
  | "getUpdates"
  | "getSystemUsage"
  | "getGpu"
  | "updates"
  | "network"
  | "chatBridge"
  | "phoneNotifications"
  | "remoteAgents"
  | "auth"
  | "loginCommand"
  | "refreshModels"
  | "projectModels"
  | "getProviderHistory"
  | "hideProviderHistory"
  | "getClaudeSdkStatus"
  | "installClaudeSdk"
  | "completeSetup"
  | "listDirectory"
  | "createDirectory"
  | "getDiff"
  | "restoreFiles"
  | "gitStatus"
  | "gitCommits"
  | "gitCommit"
  | "gitPush"
  | "gitStashes"
  | "gitStash"
  | "speechSummary"
  | "listFiles"
  | "readFile"
  | "writeFile"
  | "searchMentions"
  | "getLoop"
  | "startLoop"
  | "stopLoop"
  | "listSlashCommands"
  | "searchProjectMentions"
  | "listProjectSlashCommands"
  | "listProjectChecks"
  | "applyProjectTypeSnippet"
  | "getProjectDevServer"
  | "saveProjectDevServer"
  | "openTerminal"
  | "artifactUrl"
  | "remoteImageUrl"
>;

/** Setup, workbench and agent-configuration parts of the mock client. */
export function workbenchApi(world: MockWorld): WorkbenchApi {
  const createdFolders = new Map<string, string[]>();
  let codexFixed = false;
  let setupCompleted = false;
  const upgraded = new Map<string, string>();
  const cliUpdates = (): CliUpdateStatus => ({
    enabled: true,
    checkedAt: new Date().toISOString(),
    tools: setupChecks.flatMap(({ id, label, version }) => {
      const tool = CliTool.safeParse(id);
      if (!tool.success || !version) return [];
      const latest = id === "codex" ? "0.177.4" : id === "cursor" ? null : version;
      const current = upgraded.get(id) ?? version;
      const updateAvailable = latest !== null && latest !== current;
      return [
        {
          id: tool.data,
          label,
          current,
          latest,
          updateAvailable,
          error: null,
          executablePath: `/usr/local/bin/${id}`,
          command: updateAvailable
            ? `npm install -g @openai/codex@${latest}`
            : !latest
              ? "agent update"
              : null,
        },
      ];
    }),
  });
  // Claude Code support "installs" over ~2.5s so the setup screen shows its progress.
  let sdkInstallStarted: number | null = null;
  const sdkStatus = (): ClaudeSdkStatus => {
    const elapsed = sdkInstallStarted === null ? -1 : Date.now() - sdkInstallStarted;
    const state = elapsed < 0 ? "missing" : elapsed < 2500 ? "installing" : "ready";
    return {
      state,
      version: "0.3.318",
      source: "deps",
      location: "~/.codeden/deps",
      progress:
        state !== "installing"
          ? null
          : elapsed < 1200
            ? "Downloading @anthropic-ai/claude-agent-sdk@0.3.318 from npm"
            : "Checking the install",
      error: null,
    };
  };

  const mentionHits = (query: string) => {
    const q = query.toLowerCase();
    return allPaths()
      .filter((p) => p.path.toLowerCase().includes(q))
      .sort((a, b) => a.path.length - b.path.length)
      .slice(0, 8);
  };

  const setupStatus = (): SetupStatus => {
    const checks = setupChecks.map((check) => {
      if (check.id !== "codex") return check;
      const version = upgraded.get(check.id) ?? check.version;
      return codexFixed
        ? {
            ...check,
            version,
            state: "ok" as const,
            loggedIn: true,
            message: `v${version} · signed in with ChatGPT`,
            fix: null,
          }
        : { ...check, version, message: `Installed (${version}) but not signed in` };
    });
    const ready = checks.some(
      (c) => world.snapshot.runner.providers.some((p) => p.id === c.id) && c.state === "ok",
    );
    return {
      checkedAt: new Date().toISOString(),
      setupCompleted,
      ready,
      checks,
      warnings: [],
    };
  };

  return {
    getSetupStatus: (opts) => delay(setupStatus(), opts?.refresh ? 900 : 400),
    getMinecraftToolchain: (opts) => {
      const projects = world.snapshot.projects.filter(
        (project) => !opts?.projectId || project.id === opts.projectId,
      );
      const checkedAt = Date.now();
      return delay({
        reports: projects.map((project, index): MinecraftToolchainReport => {
          if (index > 0) {
            return {
              projectId: project.id,
              projectName: project.name,
              dir: project.path,
              minecraftBuild: "unavailable",
              reasons: [
                { code: "server-dir-missing", detail: "no Paper/Purpur server markers" },
                { code: "docker-not-found", detail: "docker is not installed" },
              ],
              java: null,
              expectedJava: null,
              gradle: { wrapper: false, files: [], version: null },
              pluginYml: null,
              serverDir: null,
              docker: { installed: false, version: null },
              checkedAt,
              cached: false,
            };
          }
          return {
            projectId: project.id,
            projectName: project.name,
            dir: project.path,
            minecraftBuild: "gradle-jdk25",
            reasons: [
              {
                code: "docker-not-found",
                detail: "docker is not installed; the compose deploy path is unavailable here",
              },
            ],
            java: { major: 25, version: "25.0.3", vendor: "OpenJDK 64-Bit Server VM" },
            expectedJava: 25,
            gradle: {
              wrapper: true,
              files: ["gradlew", "gradlew.bat", "gradle/wrapper/gradle-wrapper.properties"],
              version: "9.5.1",
            },
            pluginYml: { path: "src/main/resources/plugin.yml", apiVersion: "26.3" },
            serverDir: {
              markers: ["server.properties", "purpur.yml", "config/paper-global.yml"],
              plugins: [
                "LuckPerms",
                "Vault",
                "ViaVersion",
                "Geyser",
                "Floodgate",
                "WorldGuard",
                "WorldEdit",
              ],
            },
            docker: { installed: false, version: null },
            checkedAt,
            cached: false,
          };
        }),
      });
    },
    getLinuxToolchain: (opts) => {
      const projects = world.snapshot.projects.filter(
        (project) => !opts?.projectId || project.id === opts.projectId,
      );
      const checkedAt = Date.now();
      return delay({
        reports: projects.map((project, index): LinuxToolchainReport => {
          if (index > 0) {
            return {
              projectId: project.id,
              projectName: project.name,
              dir: project.path,
              host: "other",
              kernel: null,
              distro: { family: "unknown", id: null, name: null, version: null },
              packageManager: { name: "unknown", command: null, version: null },
              projectMarkers: [],
              signals: [],
              probes: [],
              linuxPipeline: "unavailable",
              reasons: [
                {
                  code: "host-not-linux",
                  detail: "no /etc/os-release: Linux toolchain detection runs on a Linux host",
                },
              ],
              checkedAt,
              cached: false,
            };
          }
          return {
            projectId: project.id,
            projectName: project.name,
            dir: project.path,
            host: "linux",
            kernel: "6.12.0-15-generic",
            distro: { family: "debian", id: "ubuntu", name: "Ubuntu 26.04 LTS", version: "26.04" },
            packageManager: { name: "apt", command: "apt-get", version: "3.0.3" },
            projectMarkers: ["CMakeLists.txt", "debian/control", ".github/workflows"],
            signals: [
              { id: "gtk4", file: "Cargo.toml", evidence: 'gtk4 = "0.9"' },
              { id: "ratatui", file: "Cargo.toml", evidence: 'ratatui = "0.29"' },
            ],
            probes: [
              { id: "gcc", group: "build", state: "ok", version: "15.2.0", detail: "gcc 15.2.0" },
              { id: "make", group: "build", state: "ok", version: "4.4.1", detail: "make 4.4.1" },
              {
                id: "docker",
                group: "containers",
                state: "not-running",
                version: "28.5.1",
                detail: "docker 28.5.1 is installed but its daemon is not running",
              },
              { id: "gtk4", group: "gui", state: "ok", version: "4.20.1", detail: "gtk4 4.20.1" },
              {
                id: "qt6",
                group: "gui",
                state: "missing",
                version: null,
                detail: "Package Qt6Core was not found",
              },
              {
                id: "io_uring",
                group: "runtime",
                state: "ok",
                version: "6.12.0-15-generic",
                detail: "kernel 6.12.0-15-generic supports io_uring",
              },
              {
                id: "landlock",
                group: "sandboxing",
                state: "ok",
                version: "6.12.0-15-generic",
                detail: "Landlock is in the running kernel's LSM list",
              },
              {
                id: "session",
                group: "session",
                state: "ok",
                version: "wayland",
                detail: "wayland session on wayland-0",
              },
            ],
            linuxPipeline: "ready",
            reasons: [
              {
                code: "packaging-tool-missing",
                detail: "debian/control needs dpkg-deb, which is not installed",
              },
              {
                code: "container-runtime-not-running",
                detail: "docker is installed but its daemon is not running",
              },
            ],
            checkedAt,
            cached: false,
          };
        }),
      });
    },
    getIosToolchain: (opts) => {
      const absent = { found: false, version: null, source: null } as const;
      const report: IosToolchainReport = {
        platform: "win32",
        iosBuild: "xtool",
        reasons: [
          {
            code: "not-macos",
            detail: "xcodebuild and the Simulator run only on macOS; this host is win32",
          },
          { code: "tools-only-in-wsl", detail: "found in WSL (Ubuntu), not natively on Windows" },
        ],
        stages: [
          { id: "toolchain", state: "ready", reasons: [] },
          {
            id: "project",
            state: "ready",
            reasons: [
              {
                code: "external-tool",
                detail: "1 of 1 project folder(s) look like Apple projects",
              },
            ],
          },
          {
            id: "diagnostics",
            state: "planned",
            reasons: [
              {
                code: "planned-surface",
                detail: "SourceKit-LSP is installed; the editor rail is planned",
              },
            ],
          },
          {
            id: "build",
            state: "external",
            reasons: [{ code: "external-tool", detail: "xtool builds with the darwin SDK" }],
          },
          {
            id: "test",
            state: "partial",
            reasons: [
              { code: "external-tool", detail: "swift test runs host logic tests" },
              { code: "unverified", detail: "XCTest through xtool is unverified" },
            ],
          },
          {
            id: "simulator",
            state: "external",
            reasons: [
              {
                code: "external-tool",
                detail: "a Simulator orchestrator is installed (x86sim 0.17.0)",
              },
            ],
          },
          {
            id: "device",
            state: "external",
            reasons: [
              {
                code: "external-tool",
                detail: "xtool installs to a device; the USB link is present",
              },
            ],
          },
          {
            id: "signing",
            state: "external",
            reasons: [
              { code: "external-tool", detail: "xtool signs and keeps its own identity store" },
            ],
          },
          {
            id: "debugging",
            state: "planned",
            reasons: [
              {
                code: "planned-surface",
                detail: "lldb is installed; the debugger surface is planned",
              },
            ],
          },
          {
            id: "resources",
            state: "planned",
            reasons: [
              {
                code: "unverified",
                detail: "xtool's asset-catalog and storyboard support is in flux",
              },
            ],
          },
          {
            id: "archive",
            state: "unavailable",
            reasons: [
              {
                code: "not-macos",
                detail: "archiving and IPA export need xcodebuild, which is macOS-only",
              },
            ],
          },
          {
            id: "distribute",
            state: "external",
            reasons: [
              {
                code: "external-tool",
                detail: "App Store Connect upload is a release step you run",
              },
              { code: "planned-surface", detail: "CodeDen has no upload surface" },
            ],
          },
          {
            id: "ci",
            state: "external",
            reasons: [
              { code: "external-tool", detail: "run the same commands on GitHub Actions runners" },
            ],
          },
          {
            id: "profiling",
            state: "unavailable",
            reasons: [{ code: "not-macos", detail: "Instruments is macOS-only" }],
          },
        ],
        tools: {
          xcode: { state: "not-found", version: null, detail: null },
          swift: { found: true, version: "6.4.4", source: "wsl" },
          xtool: { found: true, version: "xtool 1.25.1", source: "wsl" },
          sdk: { found: true, version: "darwin", source: "wsl" },
          sourcekitLsp: { found: true, version: "SourceKit-LSP", source: "wsl" },
          lldb: { found: true, version: "lldb version 21.0.0", source: "wsl" },
          simulator: { found: true, version: "x86sim 0.17.0", source: "wsl" },
          usbmuxd: absent,
          usbipd: { found: true, version: "4.0.0", source: "native" },
          instruments: absent,
          signing: { identities: [], source: "xtool" },
          resources: { ibtool: false, actool: false },
          wsl: { found: true, distros: ["Ubuntu"], detail: null },
        },
        projects: world.snapshot.projects.slice(0, 1).map((project) => ({
          projectId: project.id,
          projectName: project.name,
          dir: project.path,
          packageSwift: true,
          xcodeproj: [],
          xcworkspace: [],
          infoPlist: [],
          entitlements: [],
        })),
        checkedAt: Date.now(),
        cached: false,
      };
      return delay({ report }, opts?.refresh ? 900 : 400);
    },
    getAndroidToolchain: (opts) => {
      const projects = world.snapshot.projects.filter(
        (project) => !opts?.projectId || project.id === opts.projectId,
      );
      const checkedAt = Date.now();
      return delay({
        reports: projects.map((project, index): AndroidToolchainReport => {
          const ready = index === 0;
          return {
            projectId: project.id,
            projectName: project.name,
            dir: project.path,
            androidBuild: ready ? "gradle-wrapper" : "unavailable",
            reasons: ready
              ? [{ code: "device-none", detail: "adb is running but lists no device or emulator" }]
              : [
                  {
                    code: "android-cli-not-found",
                    detail: "no `android` CLI and no sdkmanager fallback on PATH",
                  },
                  {
                    code: "sdk-root-missing",
                    detail:
                      "ANDROID_HOME, ANDROID_SDK_ROOT and local.properties sdk.dir are all unset",
                  },
                  {
                    code: "gradle-wrapper-missing",
                    detail: "no gradlew/gradlew.bat, and no Android CLI to drive the build",
                  },
                ],
            java: ready
              ? { major: 17, version: "17.0.11", vendor: "OpenJDK 64-Bit Server VM" }
              : null,
            androidCli: { installed: false, version: null, path: null },
            sdkManager: ready
              ? { installed: true, version: "19.0" }
              : { installed: false, version: null },
            avdManager: { installed: ready, avds: ready ? ["Pixel_9_API_36"] : [] },
            sdk: {
              root: ready ? "/mock/Android/Sdk" : null,
              source: ready ? "ANDROID_HOME" : "none",
              platforms: ready ? ["android-36"] : [],
              buildTools: ready ? ["36.0.0"] : [],
              platformTools: ready,
              cmdlineTools: ready,
              emulator: ready,
            },
            adb: {
              installed: ready,
              version: ready ? "1.0.41" : null,
              devices: [],
              responsive: true,
            },
            emulator: {
              installed: ready,
              accel: ready ? "whpx" : "unknown",
              usable: ready,
              detail: ready ? "WHPX is installed and usable." : null,
            },
            gradle: {
              wrapper: ready,
              files: ready
                ? ["gradlew", "gradlew.bat", "gradle/wrapper/gradle-wrapper.properties"]
                : [],
              modules: ready ? ["app", "wear"] : [],
              version: ready ? "9.9.3" : null,
              flavors: ready ? ["free", "pro"] : [],
              buildTypes: ready ? ["debug", "release"] : [],
              agpVersion: ready ? "9.4.0" : null,
              compileSdk: ready ? 36 : null,
              targetSdk: ready ? 36 : null,
            },
            project: {
              manifest: ready ? "app/src/main/AndroidManifest.xml" : null,
              androidPlugin: ready ? "application" : "none",
              compose: ready,
              googleServices: false,
              localesConfig: false,
              billing: false,
              widget: false,
              wear: false,
              auto: false,
              tv: false,
            },
            signing: { configured: false, via: "none", keystore: null, apksigner: false },
            security: { jadx: null, apktool: null, androguard: null },
            suggestedChecks: ready
              ? ["gradlew.bat :app:assembleDebug", "gradlew.bat :app:testDebugUnitTest"]
              : [],
            checkedAt,
            cached: false,
          };
        }),
      });
    },
    getGameToolchain: (opts) => {
      const projects = world.snapshot.projects.filter(
        (project) => !opts?.projectId || project.id === opts.projectId,
      );
      const checkedAt = Date.now();
      return delay({
        reports: projects.map((project, index): GameToolchainReport => {
          const ready = index === 0;
          const engines: GameEngineDetection[] = ready
            ? [
                {
                  engine: "godot",
                  projectFiles: ["project.godot"],
                  tool: { path: "/usr/local/bin/godot", version: "4.8.stable.official" },
                  build: "godot-headless",
                  reasons: [
                    "Godot editor found (4.8.stable.official): headless import, project check, scripts and exports run.",
                    "Export templates for the editor's version found.",
                  ],
                  commands: [
                    { label: "Import assets", command: "godot --headless --path . --import" },
                    {
                      label: "Load the project and parse scripts and scenes",
                      command: "godot --headless --path . --quit",
                    },
                  ],
                },
              ]
            : [];
          return {
            projectId: project.id,
            projectName: project.name,
            dir: project.path,
            gameBuild: ready ? "godot-headless" : "unavailable",
            reasons: ready
              ? (engines[0]?.reasons ?? [])
              : ["No game engine project markers found in this folder."],
            engines,
            dcc: {
              blender: ready ? { path: "/usr/local/bin/blender", version: "Blender 5.3.0" } : null,
              reaper: null,
            },
            gitLfs: {
              found: ready,
              version: ready ? "git-lfs/3.7.1" : null,
              attributes: ready,
            },
            middleware: ready
              ? [
                  {
                    id: "steamworks",
                    label: "Steamworks",
                    kind: "networking",
                    evidence: ["steam_appid.txt"],
                    note: "Free SDK from Valve. The project owns its app id and credentials; CodeDen never ships them or uploads a build.",
                  },
                ]
              : [],
            shaderCompilers: ready
              ? [
                  {
                    id: "glslang",
                    label: "glslang",
                    path: "/usr/bin/glslangValidator",
                    version: "Glslang Version: 16.0.0",
                  },
                ]
              : [],
            profilers: [],
            platforms: ready
              ? [
                  {
                    id: "devkitpro",
                    label: "devkitPro homebrew",
                    projectFiles: ["Makefile"],
                    tools: [
                      {
                        id: "devkitpro-root",
                        label: "devkitPro",
                        path: "C:\\devkitPro",
                        version: null,
                      },
                    ],
                    reasons: [
                      "devkitPro found at C:\\devkitPro.",
                      "Nintendo's official SDKs are NDA material and need a devkit: CodeDen can never provide them.",
                    ],
                    commands: [{ label: "Build (Switch)", command: "make -j" }],
                  },
                ]
              : [],
            notes: ready ? ["REAPER not found: DAW work stays manual."] : [],
            checkedAt,
            cached: false,
          };
        }),
      });
    },
    getCliUpdates: () => delay(cliUpdates()),
    installCliUpdate: ({ id, latest }) => {
      if (latest) upgraded.set(id, latest);
      return delay(cliUpdates(), 900);
    },
    getSystemUsage: () => delay(mockSystemUsage(), 120),
    getGpu: () => delay(mockGpuProbe(), 120),
    getUpdates: () =>
      delay({
        current: CODEDEN_VERSION,
        latest: mockUpdate ? `${major}.${minor}.${patch + 1}` : CODEDEN_VERSION,
        updateAvailable: mockUpdate,
        enabled: true,
        mode: "notify" as const,
        checkedAt: new Date().toISOString(),
        error: null,
        command: "npm i -g codeden@latest",
        source: mockUpdate ? ("packaged" as const) : ("source" as const),
        state: "idle" as const,
        target: null,
        progress: null,
        installError: null,
        canRestart: false,
        restartCommand: "pnpm dev",
        installed: [],
        rollbackTo: null,
        canRollback: false,
        warning: null,
      }),
    // The fixtures are the provider lists; a refresh finds them unchanged.
    refreshModels: (providerId) =>
      world.snapshot.runner.providers.some((p) => p.id === providerId)
        ? delay({ providers: world.snapshot.runner.providers }, 700)
        : Promise.reject(new Error(`No provider "${providerId}" is loaded`)),
    // A project's list is the provider's own: the fixtures hold no project config.
    projectModels: (providerId, projectId) => {
      const provider = world.snapshot.runner.providers.find((p) => p.id === providerId);
      return provider
        ? delay({ providerId, projectId, models: provider.models, warnings: [] }, 300)
        : Promise.reject(new Error(`No provider "${providerId}" is loaded`));
    },
    // Three reviewer threads the vendor's app still lists, until they are hidden.
    getProviderHistory: (providerId) =>
      delay(
        {
          providerId,
          recorded: 5,
          entries: hiddenHistory.has(providerId)
            ? []
            : [1, 2, 3].map((n) => ({
                resumeToken: `mock-thread-${n}`,
                preview: `You are the independent reviewer of pull request #${40 + n}.`,
                updatedAt: new Date(Date.now() - n * 3_600_000).toISOString(),
                sessionId: `mock-review-${n}`,
                sessionTitle: `Review PR #${40 + n}`,
              })),
        },
        500,
      ),
    hideProviderHistory: (providerId) => {
      const hidden = hiddenHistory.has(providerId)
        ? []
        : ["mock-thread-1", "mock-thread-2", "mock-thread-3"];
      hiddenHistory.add(providerId);
      return delay({ providerId, hidden, missing: [], failed: [] }, 700);
    },
    updates: mockUpdatesApi(),
    network: mockNetworkApi(),
    chatBridge: mockChatBridgeApi(),
    phoneNotifications: mockPhoneNotificationsApi(),
    remoteAgents: mockRemoteAgentsApi(),
    auth: mockAuthApi(),
    loginCommand: (tool) => {
      if (tool === "codex") codexFixed = true;
      const command = {
        claude: "claude auth login",
        codex: "codex login",
        opencode: "opencode auth login",
        cursor: "agent login",
        antigravity: "agy login",
        fx: "fx login",
        grok: "grok login",
        kiro: "kiro-cli login",
        pi: "pi auth login",
        gh: "gh auth login",
        glab: "glab auth login",
      }[tool];
      const [bin = tool, ...args] = command.split(" ");
      return delay({ tool, command: bin, args });
    },
    getClaudeSdkStatus: () => delay(sdkStatus(), 120),
    installClaudeSdk: () => {
      sdkInstallStarted ??= Date.now();
      return delay(sdkStatus(), 120);
    },
    completeSetup: () => {
      setupCompleted = true;
      return delay(undefined);
    },
    listDirectory: (path, opts) => {
      const result = listDir(path, opts?.showHidden);
      for (const name of createdFolders.get(result.path ?? "") ?? []) {
        if (!opts?.showHidden && name.startsWith(".")) continue;
        result.entries.push({
          name,
          path: joinPath(result.path ?? "", name),
          hidden: name.startsWith("."),
          isGitRepo: false,
        });
      }
      return delay(result, 90);
    },
    createDirectory: async ({ parent, name }) => {
      const existing = [
        ...(createdFolders.get(parent) ?? []),
        ...listDir(parent, true).entries.map((e) => e.name),
      ];
      if (existing.some((n) => n.toLowerCase() === name.toLowerCase())) {
        throw new Error("That name is already in use");
      }
      createdFolders.set(parent, [...(createdFolders.get(parent) ?? []), name]);
      return delay({ path: joinPath(parent, name) });
    },

    getDiff: (sessionId, scope) => {
      const files = sessionDiffs[sessionId] ?? [];
      const turns = Object.values(world.transcript(sessionId).turns)
        .filter((t) => t.threadId === world.transcript(sessionId).rootThreadId)
        .map((t, i) => ({ id: t.id, index: i + 1, label: `Turn ${i + 1}`, at: t.startedAt }));
      const scoped =
        scope.kind === "turn" && scope.turnId !== turns[0]?.id ? files.slice(0, 1) : files;
      const result: DiffResult = {
        scope,
        files: scope.kind === "uncommitted" ? [] : scoped,
        turns,
        // A comparison starts from the other session's latest checkpoint, a few minutes old.
        ...(scope.kind === "compare"
          ? {
              against: {
                sessionId: scope.sessionId,
                index: 1,
                at: new Date(Date.now() - 4 * 60_000).toISOString(),
              },
            }
          : {}),
      };
      return delay(result, 150);
    },
    restoreFiles: (_sessionId, req) =>
      delay({ index: req.index ?? 0, restored: req.paths ?? [], deleted: [] }, 300),
    gitStatus: () =>
      delay({
        branch: "codeden/fix-checkout-flake",
        baseBranch: "main",
        ahead: 2,
        behind: 0,
        files: [
          { path: "src/checkout/useCart.ts", status: "M" },
          { path: "tests/e2e/checkout.spec.ts", status: "M" },
        ],
      }),
    gitCommit: () => delay({ commit: "4f2a91c" }, 400),
    gitCommits: () =>
      delay(
        {
          commits: [
            {
              sha: "4f2a91c000000000000000000000000000000000",
              subject: "Fix checkout flake",
              date: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
            },
            {
              sha: "3e1b2a0000000000000000000000000000000000",
              subject: "Add tests",
              date: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
            },
          ],
        },
        300,
      ),
    gitPush: () => delay({ remote: "origin", branch: "codeden/fix-checkout-flake" }, 600),
    gitStashes: () => delay({ stashes: [demoStash()] }, 120),
    gitStash: () => delay({ stashes: [demoStash()] }, 120),
    speechSummary: (text) =>
      delay({
        text: speechExcerpt(text, READ_ALOUD_SUMMARY_MAX_CHARS, 2),
        source: "plain" as const,
      }),
    listFiles: () =>
      delay({
        root: "~/.codeden/wt/storefront/fix-checkout-flake",
        entries: allPaths(fileTree),
        truncated: false,
      }),
    readFile: (_sessionId, path) => {
      const content =
        world.files.get(path) ??
        fileContents[path] ??
        `// ${path}\n// (mock) File contents are loaded from the session worktree.\n\nexport {};\n`;
      return delay({ path, content, sizeBytes: content.length, binary: false, truncated: false });
    },
    writeFile: (_sessionId, req) => {
      world.files.set(req.path, req.content);
      return delay({ path: req.path, sizeBytes: req.content.length });
    },
    searchMentions: (_sessionId, query) => delay(mentionHits(query), 40),
    getLoop: () => delay(null, 20),
    startLoop: () => delay(undefined, 20),
    stopLoop: () => delay(undefined, 20),
    listSlashCommands: () => delay(slashCommands, 20),
    searchProjectMentions: (_projectId, query) => delay(mentionHits(query), 40),
    listProjectSlashCommands: () => delay(slashCommands, 20),
    listProjectChecks: () =>
      delay(
        {
          checks: [{ command: "pnpm typecheck" }, { command: "pnpm test", timeoutSec: 900 }],
          problems: [],
          suggestion: null,
        },
        20,
      ),
    applyProjectTypeSnippet: () => delay({ checks: [], problems: [], suggestion: null }, 20),
    getProjectDevServer: () =>
      delay(
        {
          devServer: { command: "pnpm dev", port: 5173 },
          setup: ["pnpm install"],
          suggestion: { command: "pnpm run dev", setup: ["pnpm install --frozen-lockfile"] },
          problems: [],
          valid: true,
          sha256: "mock-project-config",
        },
        20,
      ),
    saveProjectDevServer: (_id, request) =>
      delay(
        {
          devServer: request.devServer,
          setup: request.setup,
          suggestion: { command: "pnpm run dev", setup: ["pnpm install --frozen-lockfile"] },
          problems: [],
          valid: true,
          sha256: "mock-project-config-saved",
        },
        20,
      ),
    openTerminal: (opts) => mockTerminal(opts),
    artifactUrl: (id) => artifacts[id]?.() ?? generatedIllustration(id.length),
    // No server to fetch through in mock mode (dev only): the image loads directly.
    remoteImageUrl: (url) => delay(url),
  };
}

/** A busy-looking machine whose load drifts a little between samples. */
function mockSystemUsage(): SystemUsage {
  const t = Date.now() / 7000;
  const gib = 1024 ** 3;
  return {
    sampledAt: new Date().toISOString(),
    cpu: { percent: Math.round(38 + 22 * Math.sin(t)), cores: 16 },
    memory: { usedBytes: Math.round((19.4 + 1.2 * Math.sin(t / 3)) * gib), totalBytes: 32 * gib },
    gpus: [
      {
        name: "NVIDIA GeForce RTX 4070",
        percent: Math.round(12 + 9 * Math.cos(t * 1.7)),
        memoryUsedBytes: Math.round(3.1 * gib),
        memoryTotalBytes: 12 * gib,
      },
    ],
  };
}

/** The mock machine's graphics adapters, in the shape the probe returns. */
function mockGpuProbe(): GpuProbe {
  return {
    state: "gpu",
    devices: [
      {
        name: "NVIDIA GeForce RTX 4070",
        vendor: "nvidia",
        backends: ["cuda", "vulkan", "directml"],
        driverVersion: "551.23",
        cudaVersion: "12.4",
        memoryTotalBytes: 12 * 1024 ** 3,
        unifiedMemory: false,
      },
      {
        name: "Intel(R) UHD Graphics",
        vendor: "intel",
        backends: ["vulkan", "directml"],
        driverVersion: "31.0.101.4502",
        cudaVersion: null,
        memoryTotalBytes: 1024 ** 3,
        unifiedMemory: false,
      },
    ],
    platform: "win32-x64",
    detail:
      "Win32_VideoController: 2 adapters; nvidia-smi: 1 cards (CUDA 12.4); Vulkan loader; DirectML",
    checkedAt: Date.now(),
  };
}
