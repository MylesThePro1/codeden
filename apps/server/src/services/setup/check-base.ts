import {
  MIN_NODE_VERSION,
  type SetupCheck,
  type SetupCommand,
  type SetupToolId,
} from "@codeden/contracts";
import {
  antigravityInstallCommand,
  cursorInstallCommand,
  fxInstallCommand,
  grokInstallCommand,
  kiroInstallCommand,
} from "@codeden/providers";
import type { Exec } from "../exec";
import type { BrowserProbe } from "./browsers";
import type { Locate } from "./tool-lookup";

const LABELS: Record<SetupToolId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor",
  antigravity: "Antigravity CLI",
  fx: "fx",
  grok: "Grok Build",
  kiro: "Kiro CLI",
  pi: "Pi",
  gh: "GitHub CLI",
  glab: "GitLab CLI",
  git: "git",
  browser: "Browser",
  node: "Node.js",
  processes: "Process cleanup",
};

/** The one command that installs (or updates) a tool on this platform. */
export function installFix(id: SetupToolId, platform: NodeJS.Platform): SetupCommand {
  switch (id) {
    case "claude":
      return { kind: "install", command: "npm install -g @anthropic-ai/claude-code" };
    case "codex":
      return { kind: "install", command: "npm install -g @openai/codex" };
    case "opencode":
      return {
        kind: "install",
        command: "npm install -g @opencode/cli",
        url: "https://opencode.ai/docs",
      };
    case "cursor":
      return {
        kind: "install",
        command: cursorInstallCommand(platform),
        url: "https://cursor.com/docs/cli/installation",
      };
    case "antigravity":
      return {
        kind: "install",
        command: antigravityInstallCommand(platform),
        url: "https://antigravity.google/docs/cli/getting-started/",
      };
    case "fx":
      return {
        kind: "install",
        command: fxInstallCommand(platform),
        url: "https://fx.sh/docs",
      };
    case "grok":
      return {
        kind: "install",
        command: grokInstallCommand(platform),
        url: "https://docs.x.ai/build/overview",
      };
    case "kiro":
      return {
        kind: "install",
        command: kiroInstallCommand(platform),
        url: "https://kiro.dev/docs/getting-started/installation/",
      };
    case "pi":
      return {
        kind: "install",
        command:
          platform === "win32"
            ? 'powershell -c "irm https://pi.dev/install.ps1 | iex"'
            : "curl -fsSL https://pi.dev/install.sh | sh",
        url: "https://pi.dev",
      };
    case "gh":
      return {
        kind: "install",
        command:
          platform === "win32"
            ? "winget install --id GitHub.cli"
            : platform === "darwin"
              ? "brew install gh"
              : "See https://github.com/cli/cli#installation",
        url: "https://cli.github.com",
      };
    case "glab":
      return {
        kind: "install",
        command:
          platform === "win32"
            ? "winget install --id GitLab.GLab"
            : platform === "darwin"
              ? "brew install glab"
              : "See https://gitlab.com/gitlab-org/cli#installation",
        url: "https://gitlab.com/gitlab-org/cli",
      };
    case "git":
      return {
        kind: "install",
        command:
          platform === "win32"
            ? "winget install --id Git.Git"
            : platform === "darwin"
              ? "xcode-select --install"
              : "Install git with your package manager",
        url: "https://git-scm.com/downloads",
      };
    case "browser":
      return {
        kind: "install",
        command: "Install Microsoft Edge or Google Chrome",
        url: "https://www.google.com/chrome/",
      };
    case "node":
      return {
        kind: "upgrade",
        command: `Install Node.js ${MIN_NODE_VERSION} or newer`,
        url: "https://nodejs.org",
      };
    case "processes":
      return {
        kind: "install",
        command: "winget install --id Microsoft.PowerShell",
        url: "https://aka.ms/powershell",
      };
  }
}

/** A check's fields before anything is known: not installed, not signed in. */
export function base(id: SetupToolId): Omit<SetupCheck, "state" | "message" | "durationMs"> {
  return {
    id,
    label: LABELS[id],
    installed: false,
    version: null,
    executablePath: null,
    loggedIn: null,
    authMethod: null,
    account: null,
    loginExpiresAt: null,
    fix: null,
  };
}

export type CheckResult = Omit<SetupCheck, "durationMs">;

export interface CheckEnv {
  exec: Exec;
  /** Finds a working copy of a tool (PATH, then known install locations). */
  locate: Locate;
  /** The shell of the setup terminal, for quoting sign-in commands. */
  shell: string;
  platform: NodeJS.Platform;
  nodeVersion: string;
  now: number;
  browserProbe?: Partial<BrowserProbe>;
  /** The user's home folder, where CLIs keep their settings (default: `os.homedir()`). */
  userHome?: string;
  /** Read for which login variables are set, never their values (default: `process.env`). */
  env?: NodeJS.ProcessEnv;
}
