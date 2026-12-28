import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { and, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { sessions } from "../../db/schema";
import { usageLedger } from "../../db/schema-usage";
import { writeJsonFile } from "../../json-file";
import type { LedgerRow } from "./aggregate";
import { type ClaudeScan, emptyClaudeScan, scanClaudeProjects } from "./local-usage-scan";
import { readDeepai, readFreecode } from "./local-usage-sqlite";
import { type CodeDenLink, groupTurns, type Turn } from "./local-usage-turns";

export type { CodeDenLink } from "./local-usage-turns";

export interface LocalUsageOptions {
  /** A JSON file in CodeDen's home: each read's offsets and per-message usage, never message text. */
  cacheFile: string;
  codeden: CodeDenLink;
  /** Where the other apps keep their data (default: the user's home folder). */
  home?: string;
  log?: (message: string) => void;
  now?: () => number;
  /** Shortest time between two scans (default one minute). */
  intervalMs?: number;
}

interface Cache {
  version: 1;
  claude: ClaudeScan;
  /** Rows of each other app, as last read. */
  apps: Record<string, LedgerRow[]>;
  /** Display names of the other apps' sessions that CodeDen did not start. */
  names: Record<string, string>;
}

/** How often a long first read shows and keeps what it has so far. */
const PROGRESS_MS = 20_000;

const APPS = {
  freecode: join(".freecode", "native", "data", "opencode", "opencode.db"),
  deepai: join(".deepai-code", "userdata", "statev2.sqlite"),
} as const;

/**
 * Usage of the other AI apps on this PC (Claude Code, freecode, DeepAI Code), read from their
 * own files. The report and CSV read these rows; budgets and limits never do. Scans run in the
 * background, at most once an interval, and the report gets the last known rows at once.
 */
export class LocalUsage {
  private cache: Cache;
  private rows: LedgerRow[] = [];
  private titles = new Map<string, string>();
  private skip = new Set<string>();
  private running: Promise<void> | undefined;
  private lastStart = Number.NEGATIVE_INFINITY;
  private readonly logged = new Set<string>();
  private readonly home: string;
  private readonly interval: number;

  constructor(private readonly opts: LocalUsageOptions) {
    this.home = opts.home ?? homedir();
    this.interval = opts.intervalMs ?? 60_000;
    this.cache = this.load();
    this.skip = new Set(opts.codeden.sessions().keys());
    this.rebuild();
  }

  /** The last known rows; a scan is started in the background when the last one is old. */
  refresh(): void {
    if (this.running) return;
    if (this.now() - this.lastStart < this.interval) return;
    this.running = this.scan().finally(() => {
      this.running = undefined;
    });
  }

  /** The last known rows, as they are (see `refresh`). */
  current(): LedgerRow[] {
    return this.rows;
  }

  /** The name a report shows for one of these sessions. */
  session(id: string): { title: string; pr: null } | null {
    const title = this.titles.get(id);
    return title ? { title, pr: null } : null;
  }

  /** Resolves once a scan in progress has finished (tests use it). */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  /** Reads every app now, whatever the last scan's time. */
  async scan(): Promise<void> {
    this.lastStart = this.now();
    try {
      this.skip = new Set(this.opts.codeden.sessions().keys());
      // The small databases first: the first read of Claude's transcripts can take minutes.
      for (const [app, relative] of Object.entries(APPS)) {
        await this.readApp(app, join(this.home, relative));
      }
      this.rebuild();
      let shown = this.now();
      this.cache.claude = await scanClaudeProjects(
        join(this.home, ".claude", "projects"),
        this.cache.claude,
        (file, error) => this.once(file, error),
        (partial) => {
          if (this.now() - shown < PROGRESS_MS) return;
          this.cache.claude = partial;
          this.rebuild();
          this.save();
          shown = this.now();
        },
      );
      this.rebuild();
      this.save();
    } catch (error) {
      this.once("scan", error);
    }
  }

  private async readApp(app: string, file: string): Promise<void> {
    if (!existsSync(file)) {
      delete this.cache.apps[app];
      return;
    }
    try {
      const turns: Turn[] =
        app === "freecode"
          ? await readFreecode(file, this.opts.codeden, this.cache.names)
          : readDeepai(file, this.opts.codeden, this.cache.names);
      this.cache.apps[app] = groupTurns(turns);
    } catch (error) {
      // A busy or unreadable file keeps the rows it had.
      this.once(file, error);
    }
  }

  /** Rows of Claude Code (without CodeDen's own sessions) and of the other apps. */
  private rebuild(): void {
    const claudeTurns: Turn[] = [];
    const claude = this.cache.claude;
    this.titles = new Map(Object.entries(this.cache.names));
    for (const m of Object.values(claude.messages)) {
      const sessionId = claude.sessions[m[0]] ?? "";
      if (this.skip.has(sessionId)) continue;
      claudeTurns.push({
        sessionId,
        projectId: null,
        provider: "claude",
        model: claude.models[m[2]] ?? "unknown",
        ts: new Date(m[1] * 3_600_000).toISOString(),
        input: m[3],
        output: m[4],
        reasoning: 0,
        cacheRead: m[5],
        cacheWrite: m[6],
        costUsd: null,
      });
      this.titles.set(
        sessionId,
        `Claude Code: ${claude.folders[sessionId] ?? sessionId.slice(0, 8)}`,
      );
    }
    this.rows = [...groupTurns(claudeTurns), ...Object.values(this.cache.apps).flat()];
  }

  private load(): Cache {
    const fresh: Cache = { version: 1, claude: emptyClaudeScan(), apps: {}, names: {} };
    if (!existsSync(this.opts.cacheFile)) return fresh;
    try {
      const raw = JSON.parse(readFileSync(this.opts.cacheFile, "utf8")) as Cache;
      if (raw.version !== 1 || !raw.claude || !raw.apps) throw new Error("unknown layout");
      return raw;
    } catch (error) {
      this.once(this.opts.cacheFile, error);
      return fresh;
    }
  }

  private save(): void {
    try {
      writeJsonFile(this.opts.cacheFile, this.cache);
    } catch (error) {
      this.once(this.opts.cacheFile, error);
    }
  }

  /** A problem with one file is logged once, not on every scan. */
  private once(what: string, error: unknown): void {
    if (this.logged.has(what)) return;
    this.logged.add(what);
    this.opts.log?.(`usage: skipped local usage from ${what}: ${String(error)}`);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}

/** The CodeDen side of the other apps' turns, read from CodeDen's own database. */
export function codeDenLink(db: Db): CodeDenLink {
  return {
    sessions: () =>
      new Map(
        db
          .select({
            token: sessions.resumeToken,
            sessionId: sessions.id,
            projectId: sessions.projectId,
          })
          .from(sessions)
          .where(isNotNull(sessions.resumeToken))
          .all()
          .map((s) => [s.token as string, { sessionId: s.sessionId, projectId: s.projectId }]),
      ),
    hasTurn: (sessionId, turnId) =>
      db
        .select({ one: sql<number>`1` })
        .from(usageLedger)
        .where(and(eq(usageLedger.sessionId, sessionId), eq(usageLedger.turnId, turnId)))
        .get() !== undefined,
    hasTurnAt: (sessionId, at) => {
      const when = Date.parse(at);
      if (Number.isNaN(when)) return false;
      // A turn covers the span from its start to its last usage report, with a small margin
      // for the other app's clock and message timestamps.
      const from = new Date(when - 2 * 60_000).toISOString();
      const to = new Date(when + 2 * 60_000).toISOString();
      return (
        db
          .select({ one: sql<number>`1` })
          .from(usageLedger)
          .where(
            and(
              eq(usageLedger.sessionId, sessionId),
              lte(usageLedger.ts, to),
              gte(usageLedger.updatedAt, from),
            ),
          )
          .get() !== undefined
      );
    },
  };
}
