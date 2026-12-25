import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DevServerConfig } from "@codeden/contracts";
import { conflict, errorMessage } from "../errors";
import { listening } from "../preview/leftovers";
import { localUrl, PreviewProcess } from "../preview/process";

/** How long a started dev server has to accept connections. */
const START_TIMEOUT_MS = 30_000;
/** Characters of its output kept for the failure message. */
const OUTPUT_LIMIT = 4_096;

export interface DevServerLeaseOptions {
  /** The project's `devServer`, read from its own folder. */
  config: DevServerConfig;
  /** The project folder (the config's `cwd` is relative to it). */
  projectPath: string;
  projectId: string;
  /** CodeDen's home, where the server is on record until it is gone (`preview/guard.ts`). */
  home: string;
  onOutput?: (text: string) => void;
  /** Replace the process runner (tests). */
  process?: LeaseProcess;
}

/** What a lease needs of a process: run one command, stop it, and say whether it still runs. */
export type LeaseProcess = Pick<PreviewProcess, "run" | "stop" | "isRunning">;

/**
 * A dev server an app test started, and only that one: `stop` ends it afterwards. A server
 * already listening on its port is never reused or shadowed (a second server would fail to
 * bind anyway, or silently serve something else): the run fails naming the port.
 */
export class DevServerLease {
  readonly url: string;
  private constructor(
    private readonly process: LeaseProcess,
    url: string,
  ) {
    this.url = url;
  }

  static async start(opts: DevServerLeaseOptions): Promise<DevServerLease> {
    const { config, projectPath } = opts;
    const cwd = devServerCwd(projectPath, config);
    const configured = config.port ? `http://127.0.0.1:${config.port}/` : null;
    if (configured && (await listening(configured))) {
      throw conflict(
        `Port ${config.port} is already in use. Stop the other server, or pass an explicit URL.`,
        "dev_server_port_in_use",
      );
    }
    const child = opts.process ?? new PreviewProcess(opts.home, opts.projectId, () => {});
    let output = "";
    let exited: number | null | undefined;
    const run = child.run({ folder: projectPath, cwd }, config.command, (text) => {
      output = (output + text).slice(-OUTPUT_LIMIT);
      opts.onOutput?.(text);
    });
    void run.then(
      (code) => {
        exited = code;
      },
      () => {
        exited = null;
      },
    );
    const started = Date.now();
    try {
      while (Date.now() - started < START_TIMEOUT_MS) {
        if (exited !== undefined) {
          throw new Error(
            `The dev server exited (code ${exited ?? "unknown"}) before it was ready:\n${output.trim()}`,
          );
        }
        const discovered = configured ?? localUrl(output);
        if (discovered && (await listening(discovered))) {
          // The port can answer because a foreign server holds it while ours just failed to
          // bind (it printed a URL, then exited on EADDRINUSE): never latch onto that one.
          if (exited !== undefined || !child.isRunning) {
            throw new Error(
              `The dev server exited (code ${exited ?? "unknown"}) before it was ready:\n${output.trim()}`,
            );
          }
          return new DevServerLease(child, discovered);
        }
        await delay(250, undefined, { ref: false });
      }
      throw new Error(
        `The dev server did not answer within ${START_TIMEOUT_MS / 1000}s${
          config.port
            ? ` on port ${config.port}`
            : " (its output named no local URL; set devServer.port)"
        }:\n${output.trim()}`,
      );
    } catch (error) {
      await child.stop().catch(() => undefined);
      throw new Error(errorMessage(error));
    }
  }

  /** Stop the server this lease started (its whole process tree). */
  async stop(): Promise<void> {
    await this.process.stop();
  }
}

/** The folder a dev server runs in: the project folder plus the config's `cwd`. */
export function devServerCwd(projectPath: string, config: DevServerConfig): string {
  return config.cwd ? resolve(projectPath, config.cwd) : projectPath;
}
