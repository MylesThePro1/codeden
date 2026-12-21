import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AcpAgentSetting,
  InstallCacheConfig,
  McpLinkResponse,
  RouterRuntime,
  RunnerBackendId,
  RunnerCommand,
  RunnerCommandResult,
  RunnerEvent,
} from "@codeden/contracts";
import { FORK_POINT_MISSING, type ProviderRegistry, refreshProcessPath } from "@codeden/providers";
import type { BrowserCommandHandlers } from "./browser";
import { CommandError } from "./errors";
import { detectGameToolchain } from "./game/detect";
import {
  createCheckpoint,
  diffCheckpoints,
  listCheckpoints,
  restoreFiles,
} from "./git/checkpoints";
import { cwdMissing } from "./git/exec";
import * as gitOps from "./git/ops";
import { unpushed } from "./git/unpushed";
import type { Journal } from "./journal";
import type { McpLinkChannel } from "./mcp/link-upstream";
import type { McpToolCache } from "./mcp/tool-cache";
import { listPorts } from "./ports";
import type { ProcessSupervisor } from "./process/supervisor";
import type { TerminalHost } from "./pty/terminal-host";
import type { SessionHost } from "./session-host";
import { isInside } from "./util/paths";
import type { BackgroundRegistry } from "./workspace/background";
import type { CheckRunner } from "./workspace/checks";
import type { DockerCli } from "./workspace/compose";
import type { WorkspaceFsHost } from "./workspace/fs";
import type { HookRunner } from "./workspace/hooks";
import { cleanupOf } from "./workspace/ignored";
import {
  freeWorkspace,
  removeWithLeftovers,
  stopWithLeftovers,
} from "./workspace/leftover-processes";
import { moveWorkspace } from "./workspace/move";
import { readProjectConfig } from "./workspace/project-config";
import { inspectWorkspace } from "./workspace/recovery";
import { prepareWorkspace } from "./workspace/worktree";

/** Everything command handlers need; owned by `startRunner`. */
export interface RunnerCore {
  home: string;
  /** Where this runner runs, reported in `welcome` (`docs/remote-runners.md` §5). */
  backend: RunnerBackendId;
  version: string;
  journal: Journal;
  host: SessionHost;
  terminals: TerminalHost;
  supervisor: ProcessSupervisor;
  registry: ProviderRegistry;
  /** `browser.*` handlers over the runner's `BrowserManager` (§12.2). */
  browser: BrowserCommandHandlers;
  /** `fs.*` and `transfer.*`: workspace files for a server that doesn't share this disk. */
  files: WorkspaceFsHost;
  /** `check.*`: a session's project checks (§9 Project checks). */
  checks: CheckRunner;
  /** `hook.*`: a session's project hooks (§9.1), with their own slot, never a check's. */
  hooks: HookRunner;
  /** `background.*`: runner-owned background commands (#86, §7.1). */
  backgrounds: BackgroundRegistry;
  /** The docker CLI, to take down Compose projects agents left in worktrees (#704); null: none. */
  docker: DockerCli | null;
  startedAt: string;
  emit: (event: RunnerEvent) => void;
  /** The runner's log (background work such as emptying the worktree trash). */
  log?: (message: string) => void;
  /** Cached MCP tool listings, warmed by `mcp.test` for the lazy host (#92). */
  mcpTools: McpToolCache;
  isDraining: () => boolean;
  drain: (opts: { reason: string; timeoutMs?: number; exitWhenDrained?: boolean }) => void;
  /** Point the MCP proxy at an upstream; returns the agent-facing proxy URL. */
  configureMcp: (upstream: { url: string | null; link: boolean }) => string | null;
  /** Register, update or remove the user's ACP agents (Settings → Providers). */
  configureAcpAgents?: (agents: readonly AcpAgentSetting[]) => void;
  /** Set the free-memory reserve for idle suspension (#99); optional for older cores. */
  configureIdleSuspend?: (memoryReserveMiB: number | undefined) => void;
  /** Apply the server's routers to the provider adapters (`provider.configure`). */
  configureRouters?: (routers: readonly RouterRuntime[]) => void;
  /**
   * Managed workspaces roots (#172): `<home>/wt` plus any configured folder,
   * from `CODEDEN_WORKTREES` at startup and `runner.configure` pushes.
   */
  worktreeRoots?: string[];
  /** Reuse installed node_modules between worktrees; `runner.configure` updates it. */
  installCache?: InstallCacheConfig;
  /** An `mcp.response` frame from a server connection, for the proxy's link upstream. */
  mcpResponse: (from: McpLinkChannel, frame: McpLinkResponse) => void;
  /** Exit the process shortly after the current result is sent. */
  shutdown: () => void;
}

type AnyResult = RunnerCommandResult<RunnerCommand["name"]>;

/** Extra hooks of one command's execution. */
export interface CommandExecutionOptions {
  /**
   * Report a step beginning before the result: `step` names it and `waitedMs` is how long
   * the command waited first. The server re-arms its deadline from it (#280).
   */
  progress?: (step: string, waitedMs: number) => void;
}

/** Execute one server command (§4.3). Throws `CommandError` for expected failures. */
export async function executeCommand(
  core: RunnerCore,
  command: RunnerCommand,
  opts: CommandExecutionOptions = {},
): Promise<AnyResult> {
  const { host, journal, registry, terminals } = core;
  switch (command.name) {
    case "runner.status":
      return {
        sessions: host.list(),
        ptys: terminals.ids(),
        journal: { lastSeq: journal.lastSeq, unacked: journal.unacked },
        draining: core.isDraining(),
      };
    case "runner.drain":
      core.drain(command);
      return {};
    case "runner.configure":
      core.configureIdleSuspend?.(command.idleSuspendMemoryReserveMiB);
      if (command.acpAgents) core.configureAcpAgents?.(command.acpAgents);
      if (command.worktreeRoots) core.worktreeRoots = [...command.worktreeRoots];
      if (command.installCache) core.installCache = command.installCache;
      return {
        mcpProxyUrl: core.configureMcp({
          url: command.mcpUpstreamUrl,
          link: command.mcpLink ?? false,
        }),
      };
    case "provider.configure":
      core.configureRouters?.(command.routers);
      return {};
    case "runner.shutdown":
      core.shutdown();
      return {};
    case "provider.detect": {
      // A long-lived runner would otherwise keep the PATH it started with; tools installed
      // since then are found, and agents and terminals started afterwards see them too.
      const added = await refreshProcessPath();
      if (added.length > 0) core.log?.(`PATH: picked up ${added.join(", ")}`);
      const adapters = command.providerId
        ? registry.list().filter((a) => a.id === command.providerId)
        : registry.list();
      const statuses = await Promise.all(adapters.map((a) => a.detect()));
      // A periodic availability check (the factory) only wants to know who is signed in.
      if (command.refreshModels === false) return { statuses };
      // A re-detect (after an install or a login, or "Refresh models") also refreshes model
      // lists; changes reach the server as a `providers` message as well.
      const refreshed = registry.refreshModels(adapters.map((a) => a.id));
      if (!command.waitForModels) return { statuses };
      await refreshed;
      return { statuses, providers: registry.info() };
    }
    case "provider.models": {
      const adapter = registry.get(command.providerId);
      if (!adapter) {
        throw new CommandError("unknown_provider", `No provider "${command.providerId}"`);
      }
      // Only a provider whose models depend on the project reads its folder.
      if (!adapter.capabilities().projectModels || !adapter.projectModels) {
        return { models: adapter.models(), warnings: [] };
      }
      return adapter.projectModels(command.projectDir, { refresh: command.refresh ?? false });
    }

    case "provider.oneShot": {
      const adapter = registry.get(command.providerId);
      const utility = adapter?.utilityModel?.();
      if (!utility) {
        throw new CommandError(
          "unsupported",
          `Provider ${command.providerId} has no utility model`,
        );
      }
      const model = command.model ?? utility.defaultModel;
      const text = await utility.runOneShot({
        prompt: command.prompt,
        system: command.system,
        model,
        speed: command.speed,
        timeoutMs: command.timeoutMs,
      });
      return { text, model };
    }
    case "provider.fork": {
      const adapter = registry.get(command.providerId);
      if (!adapter?.capabilities().fork || !adapter.forkConversation) {
        throw new CommandError("unsupported", `Provider ${command.providerId} cannot fork`);
      }
      try {
        const resumeToken = await adapter.forkConversation(command.resumeToken, {
          cwd: command.cwd,
          ...(command.upTo ? { upTo: command.upTo } : {}),
        });
        return { resumeToken };
      } catch (error) {
        // The conversation no longer holds the fork point: say so, apart from other failures.
        const missing = (error as { code?: unknown }).code === FORK_POINT_MISSING;
        throw new CommandError(
          missing ? FORK_POINT_MISSING : "fork_failed",
          (error as Error).message,
        );
      }
    }
    // Only the conversations the server names (from its own record) are looked at or hidden.
    case "provider.history.list": {
      const adapter = registry.get(command.providerId);
      if (!adapter?.capabilities().vendorHistory || !adapter.listVendorHistory) {
        throw new CommandError("unsupported", `Provider ${command.providerId} has no own history`);
      }
      return { entries: await adapter.listVendorHistory(command.resumeTokens) };
    }
    case "provider.history.hide": {
      const adapter = registry.get(command.providerId);
      if (!adapter?.capabilities().vendorHistory || !adapter.hideVendorHistory) {
        throw new CommandError("unsupported", `Provider ${command.providerId} has no own history`);
      }
      return adapter.hideVendorHistory(command.resumeTokens);
    }

    case "workspace.prepare":
      if (core.isDraining()) throw new CommandError("draining", "Runner is draining");
      return prepareWorkspace(command, {
        home: core.home,
        roots: core.worktreeRoots,
        supervisor: core.supervisor,
        emit: core.emit,
        ...(core.installCache ? { installCache: { config: core.installCache } } : {}),
      });
    case "workspace.role": {
      const cwd = join(core.home, "orchestrator");
      await mkdir(cwd, { recursive: true });
      return { cwd };
    }
    case "workspace.busy":
      return {
        busy:
          host
            .list()
            .some((s) => s.state === "running" && command.sessionIds.includes(s.sessionId)) ||
          core.supervisor.list().some((p) => isInside(command.path, p.cwd)) ||
          terminals.hasUnder(command.path) ||
          command.sessionIds.some((id) => core.browser.has?.(id)),
      };
    case "workspace.tools":
      return freeWorkspace(command.path, command.sessionIds, {
        terminals,
        browser: core.browser,
        supervisor: core.supervisor,
      });
    case "workspace.inspect": {
      const { config, error } = await readProjectConfig(command.repoPath);
      if (error) core.log?.(`cleanup: ${error}`);
      return inspectWorkspace(command, core.home, core.worktreeRoots, cleanupOf(config));
    }
    case "workspace.move":
      return moveWorkspace(command, core.home, core.worktreeRoots, core.log);
    case "workspace.remove":
      // A release closes terminals and ends what runs in the worktree itself.
      if (
        command.expected &&
        !command.release &&
        (host.list().some((s) => s.state === "running" && command.users?.includes(s.sessionId)) ||
          terminals.hasUnder(command.path) ||
          command.users?.some((id) => core.browser.has?.(id)) ||
          core.supervisor.list().some((p) => isInside(command.path, p.cwd)))
      )
        throw new CommandError(
          "worktree_in_use",
          "Terminal, browser or process still using this workspace",
        );
      return removeWithLeftovers(command, {
        home: core.home,
        roots: core.worktreeRoots,
        supervisor: core.supervisor,
        terminals,
        browser: core.browser,
        log: core.log,
        docker: core.docker,
      });

    case "session.start":
      if (core.isDraining()) throw new CommandError("draining", "Runner is draining");
      return host.start(command);
    case "session.send":
      // No new turns while draining: each one would hold the drain open until its timeout.
      if (core.isDraining()) throw new CommandError("draining", "Runner is draining");
      await host.send(command, opts.progress);
      return {};
    case "session.steer":
      await host.steer(command);
      return {};
    case "session.interrupt":
      await host.interrupt(command.sessionId);
      return {};
    case "session.compact":
      await host.compact(command.sessionId, command.focus);
      return {};
    case "session.rewind":
      await host.rewind(command.sessionId);
      return {};
    case "session.respond":
      await host.respond(command);
      return {};
    case "session.configure":
      await host.configure(command);
      return {};
    case "session.stop": {
      core.checks.cancel(command.sessionId);
      core.hooks.cancel(command.sessionId);
      // The session's background trees go with it, explicitly (#86): no orphans for the
      // leftover sweep to miss on Windows once the provider tree is gone.
      await core.backgrounds.stopSession(command.sessionId);
      const ctx = {
        home: core.home,
        roots: core.worktreeRoots,
        supervisor: core.supervisor,
        cwds: () => host.cwds(),
      };
      await stopWithLeftovers({ ...ctx, log: core.log }, command.sessionId, async () => {
        await host.stop(command.sessionId);
        // The session's browser context (cookies, tabs) ends with the session.
        await core.browser.closeSession(command.sessionId);
      });
      return {};
    }

    case "pty.open":
      return terminals.open(command);
    case "pty.input":
      terminals.input(command.ptyId, command.data);
      return {};
    case "pty.resize":
      terminals.resize(command.ptyId, command.cols, command.rows);
      return {};
    case "pty.attach":
      return terminals.attach(command.ptyId);
    case "pty.close":
      await terminals.close(command.ptyId);
      return {};

    case "check.run":
      return core.checks.run(command);
    case "check.cancel":
      return { cancelled: core.checks.cancel(command.sessionId) };

    case "hook.run":
      return core.hooks.run(command);
    case "hook.cancel":
      return { cancelled: core.hooks.cancel(command.sessionId) };

    case "background.start":
      return core.backgrounds.start(command);
    case "background.poll":
      return core.backgrounds.poll(command.sessionId, command.commandId);
    case "background.stop":
      return core.backgrounds.stop(command.sessionId, command.commandId);
    case "background.stopSession":
      return { stopped: await core.backgrounds.stopSession(command.sessionId) };
    case "background.list":
      return { commands: core.backgrounds.list(command.sessionId) };

    case "git.checkpoint": {
      const cp = await createCheckpoint(command.cwd, command.sessionId, command.index);
      const { index, ref, commit } = cp;
      core.emit({ kind: "checkpoint.created", sessionId: command.sessionId, index, ref, commit });
      return { ref: cp.ref, commit: cp.commit };
    }
    case "git.status":
      return gitOps.status(command.cwd);
    case "git.unpushed":
      return unpushed(command.cwd);
    case "git.diff":
      return gitOps.diff(command);
    case "git.branches":
      return gitOps.branches(command);
    case "git.conflicts":
      return gitOps.mergeConflicts(command);
    case "git.commit":
      return gitOps.commit(command);
    case "git.push":
      return gitOps.push(command);

    case "checkpoint.list":
      if (command.settled) await host.settled(command.sessionId);
      return { checkpoints: await listCheckpoints(command.cwd, command.sessionId) };
    case "checkpoint.diff":
      return diffCheckpoints(command.cwd, command.sessionId, command.from, command.to);
    case "checkpoint.restoreFiles":
      return restoreFiles(command.cwd, command.sessionId, command.index, command.paths);

    case "ports.list":
      return { ports: await listPorts(command.probe) };

    case "game.detect":
      if (!existsSync(command.cwd)) throw cwdMissing(command.cwd);
      return detectGameToolchain(command.cwd, { refresh: command.refresh });

    case "mcp.test": {
      // Loaded on first use: the MCP client adds about 300 ms to every runner start otherwise.
      const { testMcpServer } = await import("./mcp/server-test");
      return testMcpServer({
        spec: command.spec,
        cwd: command.cwd,
        expandEnv: command.expandEnv,
        stdioEnv: command.stdioEnv,
        timeoutMs: command.timeoutMs,
        clientVersion: core.version,
        supervisor: core.supervisor,
        toolCache: core.mcpTools,
      });
    }

    case "fs.list":
    case "fs.stat":
    case "fs.read":
    case "fs.write":
    case "transfer.open":
    case "transfer.read":
    case "transfer.write":
    case "transfer.close":
      return core.files.execute(command);

    default: {
      // Only `browser.*` commands reach here (checked by the type below).
      const browserCommand: Extract<RunnerCommand, { name: `browser.${string}` }> = command;
      return core.browser.execute(browserCommand);
    }
  }
}
