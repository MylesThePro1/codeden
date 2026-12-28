import {
  type BackendStatus,
  CODEDEN_VERSION,
  type SandboxRef,
  type SandboxSummary,
} from "@codeden/contracts";
import type { ExecLinkConfig } from "../../runner/transport-exec";
import { sshLink } from "../../runner/transport-exec";
import { type Exec, type ExecResult, runTool } from "../../services/exec";
import { BackendError, type ExecutionBackend } from "../backend";

export interface SshBackendOptions {
  /** Runs `ssh` (tests script it). */
  exec?: Exec;
  /** The `ssh` command (default: `ssh` on PATH). */
  command?: string;
  /** Default remote host when a sandbox ref does not carry one. */
  host?: string;
  /** How long a detect result is reused (default 30 s). */
  detectTtlMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

const QUICK_MS = 30_000;

/** Parse `user@host:path` (or `host` / `host:path`) into its host and remote home. */
export function parseSshRef(container: string): { host: string; home: string | null } {
  const colon = container.indexOf(":");
  if (colon > 0 && !container.slice(0, colon).includes("/")) {
    const host = container.slice(0, colon);
    const home = container.slice(colon + 1).trim();
    return { host, home: home || null };
  }
  return { host: container, home: null };
}

/**
 * The `ssh` execution backend (`docs/remote-runners.md`, issue #276): a runner on an
 * SSH-reachable machine, reached through `ssh <host> codeden runner-link`. There is no
 * sandbox to make or remove: the runner already runs on the remote host, in its own home.
 * A `sandboxRef` of `user@host:path` names that host and home.
 */
export class SshBackend implements ExecutionBackend {
  readonly id = "ssh" as const;
  private readonly exec: Exec;
  private detected: { at: number; status: BackendStatus } | undefined;
  private readonly detectTtlMs: number;
  private readonly now: () => number;

  constructor(private readonly opts: SshBackendOptions = {}) {
    this.exec = opts.exec ?? runTool;
    this.detectTtlMs = opts.detectTtlMs ?? 30_000;
    this.now = opts.now ?? (() => Date.now());
  }

  private get command(): string {
    return this.opts.command ?? "ssh";
  }

  async detect(opts: { refresh?: boolean } = {}): Promise<BackendStatus> {
    const now = this.now();
    if (!opts.refresh && this.detected && now - this.detected.at < this.detectTtlMs)
      return this.detected.status;
    const result = await this.exec(this.command, ["-V"], { timeoutMs: 15_000 }).catch(
      (): ExecResult => ({
        code: 127,
        stdout: "",
        stderr: "",
        notFound: true,
        timedOut: false,
        path: null,
      }),
    );
    // `ssh -V` prints its version to stderr and exits 0.
    const version = (result.stderr || result.stdout).match(/OpenSSH_([^\s,]+)/)?.[1] ?? null;
    const available = !result.notFound && result.code === 0;
    const status: BackendStatus = {
      backend: "ssh",
      available,
      code: available ? "ok" : result.notFound ? "not_found" : "detect_failed",
      version,
      reason: available
        ? null
        : result.notFound
          ? "SSH client not found"
          : "SSH client could not be checked",
      fix: available ? null : "Install OpenSSH and make sure `ssh` is on PATH",
    };
    this.detected = { at: now, status };
    return status;
  }

  async prepare(): Promise<{ image: string }> {
    return { image: `codeden@${CODEDEN_VERSION}` };
  }

  async provision(): Promise<SandboxRef> {
    throw new BackendError(
      "SSH runners are attached, not provisioned: configure the host and home, then add the runner",
    );
  }

  openLink(ref: SandboxRef): ExecLinkConfig {
    const { host, home } = parseSshRef(ref.container);
    const extra = home ? ["--home", home] : [];
    return sshLink(host, extra);
  }

  async state(ref: SandboxRef): Promise<SandboxSummary["state"] | null> {
    const { host } = parseSshRef(ref.container);
    try {
      const result = await this.exec(this.command, [host, "true"], { timeoutMs: QUICK_MS });
      if (result.notFound || result.timedOut || result.code !== 0) return null;
      return "running";
    } catch {
      return null;
    }
  }

  async start(): Promise<void> {
    // Nothing to start: the runner is already running on the remote host.
  }

  async stop(): Promise<void> {
    // Nothing to stop: CodeDen does not own the remote runner's lifecycle.
  }

  async remove(): Promise<void> {
    // Nothing to remove: the remote home and its runner are the operator's.
  }

  async list(): Promise<SandboxSummary[]> {
    return [];
  }
}
