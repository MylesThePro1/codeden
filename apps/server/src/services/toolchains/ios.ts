import { readdirSync } from "node:fs";
import {
  firstOutputLine,
  type IosProjectProbe,
  type IosResourceProbe,
  type IosSigningProbe,
  type IosToolchainReport,
  type IosToolProbe,
  type IosToolsProbe,
  type IosWslProbe,
  type IosXcodeProbe,
  parseSigningIdentities,
  parseSwiftSdks,
  parseSwiftVersion,
  parseWslDistros,
  parseXcodeVersion,
} from "@codeden/contracts";
import type { Exec } from "../exec";
import { buildStages, summaryReasons, verdict } from "./ios-stages";

/** A hanging CLI never stalls the settings page. */
const TOOL_TIMEOUT_MS = 10_000;
/** Starting the WSL VM can be slower than a native CLI. */
const WSL_TIMEOUT_MS = 20_000;

/** Runs in the default WSL distribution; prints nothing (non-zero) when the tool is absent. */
function wslToolCommand(tool: string): string {
  return `command -v ${tool} >/dev/null 2>&1 && ${tool} --version`;
}

/** One line per Simulator orchestrator found in WSL (their --version formats are unverified). */
const WSL_SIMULATOR_COMMAND =
  'for t in x86sim simbox; do command -v "$t" >/dev/null 2>&1 && "$t" --version 2>&1 | head -n1; done; true';

const ABSENT: IosToolProbe = { found: false, version: null, source: null };

/** The project fields detection needs (a `Project` satisfies it). */
export interface IosProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface IosToolchainDeps {
  exec: Exec;
  platform?: NodeJS.Platform;
  now?: () => number;
}

interface HostProbes {
  platform: NodeJS.Platform;
  tools: IosToolsProbe;
}

/** Read one project folder's Apple-project markers (top level only; cheap and uncached). */
export function probeProject(project: IosProjectRef): IosProjectProbe {
  let entries: string[] = [];
  try {
    entries = readdirSync(project.path);
  } catch {
    // A missing folder is simply a project with no markers.
  }
  const named = (suffix: string) => entries.filter((entry) => entry.endsWith(suffix));
  return {
    projectId: project.id,
    projectName: project.name,
    dir: project.path,
    packageSwift: entries.includes("Package.swift"),
    xcodeproj: named(".xcodeproj"),
    xcworkspace: named(".xcworkspace"),
    infoPlist: entries.filter((entry) => entry === "Info.plist"),
    entitlements: named(".entitlements"),
  };
}

/**
 * Bounded probes for the iOS/macOS toolchain: `xcodebuild -version`, `swift --version`,
 * `xtool --version`, the darwin SDK (`swift sdk list`), SourceKit-LSP, lldb, Simulator
 * orchestrators, usbmuxd/usbipd, signing identities, Xcode's resource tools and
 * Instruments, WSL presence (`wsl -l -q`) and, on Windows, the same tools inside the
 * default WSL distribution when they are missing natively. Nothing here downloads,
 * installs, signs in or launches an app; a missing tool is a reason, never an error.
 * Host probes are cached until a refresh is asked for; project markers are read every time.
 */
export class IosToolchain {
  private hostCache: HostProbes | null = null;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;

  constructor(private readonly deps: IosToolchainDeps) {
    this.platform = deps.platform ?? process.platform;
    this.now = deps.now ?? (() => Date.now());
  }

  async detect(
    projects: IosProjectRef[],
    opts: { refresh?: boolean } = {},
  ): Promise<IosToolchainReport> {
    const fromCache = this.hostCache !== null && !opts.refresh;
    if (!fromCache) this.hostCache = await this.probeHost();
    const host = this.hostCache as HostProbes;
    const projectProbes = projects.map(probeProject);
    return {
      platform: host.platform,
      iosBuild: verdict(host.tools),
      reasons: summaryReasons(host.platform, host.tools),
      stages: buildStages(host.platform, host.tools, projectProbes),
      tools: host.tools,
      projects: projectProbes,
      checkedAt: this.now(),
      cached: fromCache,
    };
  }

  /** Drop the cached host report (the user changed their toolchain). */
  clear(): void {
    this.hostCache = null;
  }

  private async probeHost(): Promise<HostProbes> {
    const platform = this.platform;
    const wsl = await this.probeWsl();
    const inWsl = platform === "win32" && wsl.distros.length > 0;
    const xcode = await this.probeXcode();
    const swift = await this.probeAnywhere("swift", parseSwiftVersion, inWsl);
    const xtool = await this.probeAnywhere("xtool", firstOutputLine, inWsl);
    const sdk = await this.probeSdk(swift);
    const sourcekitLsp = await this.probeAnywhere("sourcekit-lsp", firstOutputLine, inWsl);
    const lldb = await this.probeAnywhere("lldb", firstOutputLine, inWsl);
    const simulator = await this.probeSimulator(inWsl);
    const usbmuxd = await this.probeNative("usbmuxd", ["--help"], firstOutputLine);
    const usbipd =
      platform === "win32"
        ? await this.probeNative("usbipd", ["--version"], firstOutputLine)
        : ABSENT;
    const instruments = platform === "darwin" ? await this.probeXcrun("xctrace") : ABSENT;
    const resources: IosResourceProbe =
      platform === "darwin"
        ? {
            ibtool: (await this.probeXcrun("ibtool")).found,
            actool: (await this.probeXcrun("actool")).found,
          }
        : { ibtool: false, actool: false };
    const signing = await this.probeSigning(xtool);
    return {
      platform,
      tools: {
        xcode,
        swift,
        xtool,
        sdk,
        sourcekitLsp,
        lldb,
        simulator,
        usbmuxd,
        usbipd,
        instruments,
        signing,
        resources,
        wsl,
      },
    };
  }

  private async probeXcode(): Promise<IosXcodeProbe> {
    if (this.platform !== "darwin") return { state: "not-found", version: null, detail: null };
    const result = await this.deps.exec("xcodebuild", ["-version"], { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound) return { state: "not-found", version: null, detail: null };
    const output = `${result.stdout}\n${result.stderr}`;
    const version = parseXcodeVersion(output);
    if (result.code === 0 && version) return { state: "xcode", version, detail: null };
    const detail = firstOutputLine(result.stderr) ?? firstOutputLine(result.stdout);
    const clt = /command line tools|active developer directory/i.test(output);
    return { state: clt ? "command-line-tools" : "broken", version, detail };
  }

  private async probeNative(
    command: string,
    args: string[],
    parseVersion: (output: string) => string | null,
  ): Promise<IosToolProbe> {
    const result = await this.deps.exec(command, args, { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound) return ABSENT;
    return {
      found: true,
      version: parseVersion(`${result.stdout}\n${result.stderr}`),
      source: "native",
    };
  }

  /** The tool on this host, or inside WSL when this host has none and a distro exists. */
  private async probeAnywhere(
    command: string,
    parseVersion: (output: string) => string | null,
    inWsl: boolean,
  ): Promise<IosToolProbe> {
    const native = await this.probeNative(command, ["--version"], parseVersion);
    if (native.found || !inWsl) return native;
    return this.probeWslTool(command, parseVersion);
  }

  private async probeWslTool(
    tool: string,
    parseVersion: (output: string) => string | null,
  ): Promise<IosToolProbe> {
    const result = await this.deps.exec("wsl.exe", ["-e", "sh", "-c", wslToolCommand(tool)], {
      timeoutMs: WSL_TIMEOUT_MS,
    });
    if (result.notFound || result.timedOut || result.code !== 0) return ABSENT;
    return {
      found: true,
      version: parseVersion(`${result.stdout}\n${result.stderr}`),
      source: "wsl",
    };
  }

  /** The darwin Swift SDK xtool extracted from the user's Xcode.xip, run where swift was found. */
  private async probeSdk(swift: IosToolProbe): Promise<IosToolProbe> {
    if (!swift.found) return ABSENT;
    const result =
      swift.source === "wsl"
        ? await this.deps.exec("wsl.exe", ["-e", "swift", "sdk", "list"], {
            timeoutMs: WSL_TIMEOUT_MS,
          })
        : await this.deps.exec("swift", ["sdk", "list"], { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound || result.timedOut) return ABSENT;
    const darwin = parseSwiftSdks(`${result.stdout}\n${result.stderr}`).find((id) =>
      /^darwin/i.test(id),
    );
    return { found: darwin !== undefined, version: darwin ?? null, source: swift.source };
  }

  /** x86Sim or Simbox, natively or (on Windows) inside WSL; both are user-installed and external. */
  private async probeSimulator(inWsl: boolean): Promise<IosToolProbe> {
    const x86sim = await this.probeNative("x86sim", ["--version"], firstOutputLine);
    if (x86sim.found) return x86sim;
    const simbox = await this.probeNative("simbox", ["--version"], firstOutputLine);
    if (simbox.found) return simbox;
    if (!inWsl) return ABSENT;
    const result = await this.deps.exec("wsl.exe", ["-e", "sh", "-c", WSL_SIMULATOR_COMMAND], {
      timeoutMs: WSL_TIMEOUT_MS,
    });
    const line = result.notFound || result.timedOut ? null : firstOutputLine(result.stdout);
    return line === null ? ABSENT : { found: true, version: line, source: "wsl" };
  }

  /** `xcrun -f <tool>`: Apple's command-line tools ship with Xcode, macOS only. */
  private async probeXcrun(tool: string): Promise<IosToolProbe> {
    const result = await this.deps.exec("xcrun", ["-f", tool], { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound || result.code !== 0) return ABSENT;
    return { found: true, version: firstOutputLine(result.stdout), source: "native" };
  }

  private async probeSigning(xtool: IosToolProbe): Promise<IosSigningProbe> {
    if (this.platform !== "darwin") {
      return { identities: [], source: xtool.found ? "xtool" : "none" };
    }
    const result = await this.deps.exec("security", ["find-identity", "-v", "-p", "codesigning"], {
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    const identities = result.notFound
      ? []
      : parseSigningIdentities(`${result.stdout}\n${result.stderr}`);
    return { identities, source: identities.length > 0 ? "keychain" : "none" };
  }

  private async probeWsl(): Promise<IosWslProbe> {
    const empty: IosWslProbe = { found: false, distros: [], detail: null };
    if (this.platform !== "win32") return empty;
    const result = await this.deps.exec("wsl.exe", ["-l", "-q"], { timeoutMs: TOOL_TIMEOUT_MS });
    if (result.notFound) return empty;
    return {
      found: true,
      distros: parseWslDistros(result.stdout),
      detail:
        result.code === 0
          ? null
          : (firstOutputLine(result.stderr) ?? firstOutputLine(result.stdout)),
    };
  }
}
