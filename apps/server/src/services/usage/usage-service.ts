import { dirname, join } from "node:path";
import {
  type BillingMode,
  type BudgetsResponse,
  type GitHubPrRef,
  type InboxItem,
  type ProjectSpend,
  type RateLimitsResponse,
  type RateLimitWindow,
  type SessionUsage,
  type UsageQuery,
  type UsageReport,
  UsageSettings,
  type UsageSettingsInit,
  type UsageSettingsResponse,
} from "@codeden/contracts";
import { and, eq, getTableColumns, inArray, isNotNull, like, lt, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { automations, githubPrs, projects, sessions } from "../../db/schema";
import { rateLimitWindows, usageLedger } from "../../db/schema-usage";
import type { EventStore } from "../../events/store";
import { writeJsonFile } from "../../json-file";
import { loadUserJsonFile } from "../../user-json-file";
import { badRequest, errorMessage } from "../errors";
import { FILE_RESET_NOTICES, reportFileReset } from "../file-reset-notice";
import {
  addDays,
  countedUsd,
  dayKey,
  dayOf,
  dayStart,
  type LedgerRow,
  type PricedRow,
  priceRow,
  totalsOf,
} from "./aggregate";
import { periodStart, toWindow } from "./alerts";
import { backfillEstimatedTokensCooperatively, backfillUsageLedger } from "./backfill";
import { BudgetWatch } from "./budget-watch";
import {
  CLAUDE_LIMITS_FILE,
  claudeStatuslineCommand,
  claudeStatuslineScript,
  ensureClaudeStatuslineScript,
  readClaudeLimits,
} from "./claude-statusline";
import { DayShares } from "./day-shares";
import { DayTotals } from "./day-totals";
import { FREE_PRICES } from "./free-prices";
import { backfillLocalUsage } from "./local-backfill";
import type { LocalUsage } from "./local-usage";
import { opencodeGoLimitWindows } from "./opencode-go-limits";
import { BUNDLED_PRICES } from "./prices";
import { buildReport, type ReportNames, toCsv } from "./report";
import { atOnce, each, inSlices, type Job } from "./slices";
import { subagentCosts } from "./subagents";

export interface UsageServiceOptions {
  db: Db;
  store: EventStore;
  /** Usage of the other AI apps on this PC: in reports and CSV only. */
  local?: LocalUsage;
  /** `usage-settings.json` in the data directory. */
  settingsFile: string;
  /** How each provider is paid for (from login detection). */
  billing?: () => Promise<Record<string, BillingMode>>;
  /** Delay before checking budgets and limits after usage arrives (default 1.5 s). */
  alertDelayMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

const LOCAL_DELAY_MS = 60_000;

/** Usage and cost reports, budgets and rate-limit alerts (§12.6), over the usage ledger. */
export class UsageService {
  private readonly shares: DayShares;
  private readonly totals = new DayTotals((day) => this.forLimits(this.rows(day, day)));
  private readonly watch: BudgetWatch;
  private cachedSettings: UsageSettings | undefined;
  /** The day it last was. */
  private latestDay = "";
  private localTimer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly opts: UsageServiceOptions) {
    this.shares = new DayShares(opts.db);
    this.watch = new BudgetWatch({
      db: opts.db,
      store: opts.store,
      settings: () => this.settings(),
      settingsFile: opts.settingsFile,
      totals: this.totals,
      timezone: () => this.timezone(),
      today: () => this.today(),
      now: () => this.now(),
      windows: () => this.rateLimitWindows(),
      ...(opts.alertDelayMs !== undefined ? { delayMs: opts.alertDelayMs } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    });
  }

  /** Backfill turns from before the ledger, then watch usage for budgets and limits. */
  start(): void {
    this.stopped = false;
    const added = backfillUsageLedger(this.opts.db);
    if (added > 0) this.opts.log?.(`usage: backfilled ${added} turns into the ledger`);
    // Estimating tokens reads whole turns: chunked in the background so a huge old turn never
    // holds startup or a request behind it (#640).
    void this.estimatePastTurns();
    const local = backfillLocalUsage(this.opts.db);
    if (local > 0) this.opts.log?.(`usage: filled ${local} turns from the tools' own records`);
    ensureClaudeStatuslineScript(this.home());
    this.watch.start();
    // Read ahead, once start-up is over, so the Usage page has the other apps when it opens.
    this.localTimer = setTimeout(() => this.opts.local?.refresh(), LOCAL_DELAY_MS);
    this.localTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.localTimer);
    this.watch.stop();
  }

  private async estimatePastTurns(): Promise<void> {
    try {
      const estimated = await backfillEstimatedTokensCooperatively(this.opts.db, {
        stopped: () => this.stopped,
      });
      if (!this.stopped && estimated > 0) {
        this.opts.log?.(`usage: estimated tokens for ${estimated} turns`);
      }
    } catch (error) {
      if (!this.stopped)
        this.opts.log?.(`usage: estimating tokens stopped: ${errorMessage(error)}`);
    }
  }

  // ---------------------------------------------------------------- settings

  settings(): UsageSettings {
    if (!this.cachedSettings) {
      // A broken file is kept as a copy before the next save can overwrite the user's budgets.
      const { value, reset } = loadUserJsonFile(this.opts.settingsFile, UsageSettings);
      const { store, log } = this.opts;
      if (reset) reportFileReset(reset, FILE_RESET_NOTICES.usageSettings, { store, log });
      this.cachedSettings = value;
    }
    return this.cachedSettings;
  }

  settingsResponse(): UsageSettingsResponse {
    return { settings: this.settings(), bundledPrices: [...BUNDLED_PRICES, ...FREE_PRICES] };
  }

  saveSettings(input: UsageSettingsInit): UsageSettingsResponse {
    const parsed = UsageSettings.safeParse(input);
    if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid settings");
    const ids = parsed.data.budgets.map((b) => b.id);
    if (new Set(ids).size !== ids.length) throw badRequest("Budget ids must be unique");
    this.settings(); // Load first: a broken file on disk is kept as a copy before this write.
    writeJsonFile(this.opts.settingsFile, parsed.data);
    this.cachedSettings = parsed.data;
    this.forgetDays();
    this.watch.settingsChanged();
    return this.settingsResponse();
  }

  timezone(): string {
    return this.settings().timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  today(): string {
    const today = dayKey(this.now(), this.timezone());
    // The clock was set back over midnight: a day read as over goes on.
    if (today < this.latestDay) this.forgetDays();
    this.latestDay = today;
    return today;
  }

  private forgetDays(): void {
    this.totals.clear();
    this.shares.clear();
  }

  // ---------------------------------------------------------------- reports

  async report(q: UsageQuery): Promise<UsageReport> {
    if (q.from > q.to) throw badRequest("`from` must not be after `to`");
    const length = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000) + 1;
    const timezone = this.timezone();
    const billing = await this.billing();
    const from = addDays(q.from, -length);
    this.opts.local?.refresh();
    const rows = await this.withLocal(from, q.to);
    const names = this.localNames(await inSlices(this.names(rows)));
    return inSlices(buildReport(rows, q, timezone, names, billing));
  }

  /** The CSV export, in parts. */
  async csv(q: UsageQuery): Promise<string[]> {
    this.opts.local?.refresh();
    const rows = await this.withLocal(q.from, q.to);
    return inSlices(toCsv(rows, q, this.localNames(await inSlices(this.names(rows)))));
  }

  async sessionUsage(sessionId: string): Promise<SessionUsage> {
    const prices = this.settings().prices;
    const rows = this.turns(eq(usageLedger.sessionId, sessionId));
    rows.sort((a, b) => a.ts.localeCompare(b.ts));
    const session = this.opts.db
      .select({ provider: sessions.provider, model: sessions.model })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    const provider = rows[0]?.provider ?? session?.provider;
    const billing = provider ? ((await this.billing())[provider] ?? "unknown") : "unknown";
    return {
      sessionId,
      totals: totalsOf(rows),
      billing,
      turns: rows.map((r) => ({
        turnId: r.turnId,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        reasoningTokens: r.reasoningTokens,
        costUsd: r.costUsd,
        costSource: r.costSource,
        ...(r.unpriced ? { unpriced: true } : {}),
        ...(r.unreported ? { unreported: true } : {}),
        ...(r.tokensEstimated ? { tokensEstimated: true } : {}),
      })),
      // Display only: what each subagent cost, for its card (§7.3); never part of the totals.
      subagents: session ? subagentCosts(this.opts.db, sessionId, session, prices) : [],
    };
  }

  async projectSpend(projectId: string): Promise<ProjectSpend> {
    const today = this.today();
    const first = addDays(today, -13);
    const monthStart = periodStart("monthly", today);
    const from = [monthStart, first].sort()[0] ?? first;
    const rows = await inSlices(this.read(from, today, projectId));
    const byDay = new Map<string, number>();
    const byModel = new Map<string, number>();
    for (const r of rows) {
      byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.costUsd);
      byModel.set(r.model, (byModel.get(r.model) ?? 0) + r.costUsd);
    }
    const since = (day: string) =>
      round([...byDay].reduce((sum, [d, usd]) => (d >= day ? sum + usd : sum), 0));
    const topModel = [...byModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const billing = await this.billing();
    return {
      projectId,
      todayUsd: since(today),
      last7Usd: since(addDays(today, -6)),
      monthUsd: since(monthStart),
      estimated: rows.some((r) => r.costSource !== "reported"),
      dailyUsd: Array.from({ length: 14 }, (_, i) => round(byDay.get(addDays(first, i)) ?? 0)),
      topModel,
      budgets: (await this.watch.loadStatuses()).filter((b) => b.budget.projectId === projectId),
      billing: Object.fromEntries(
        [...new Set(rows.map((r) => r.provider))].map((p) => [p, billing[p] ?? "unknown"]),
      ),
    };
  }

  /**
   * Spend (USD) and tokens since a local day, for a project or everything, optionally only of
   * some sessions (factory limits): `which` picks them from those that spent something, so the
   * read follows the day and not every session there ever was.
   */
  spendSince(
    day: string,
    projectId?: string,
    which?: (sessionIds: string[]) => ReadonlySet<string>,
  ): { usd: number; tokens: number } {
    const rows = this.rows(day, this.today(), projectId);
    const counted = which?.([...new Set(rows.map((r) => r.sessionId))]);
    const wanted = counted ? rows.filter((r) => counted.has(r.sessionId)) : rows;
    const t = totalsOf(wanted);
    const usd = this.forLimits(wanted).reduce((sum, r) => sum + countedUsd(r), 0);
    return {
      usd: Math.max(0, round(usd)),
      tokens: t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens,
    };
  }

  /**
   * Priced ledger turns of these sessions, all time (a factory item's cost): indexed by the
   * ledger's primary key, read in chunks so no query has too many parameters.
   */
  turnsOf(sessionIds: ReadonlySet<string>): PricedRow[] {
    const ids = [...sessionIds];
    const rows: PricedRow[] = [];
    for (let i = 0; i < ids.length; i += SESSION_CHUNK) {
      const chunk = ids.slice(i, i + SESSION_CHUNK);
      rows.push(...this.turns(inArray(usageLedger.sessionId, chunk)));
    }
    return this.forLimits(rows);
  }

  /** How each provider is paid for (login detection), for "API-equivalent" figures. */
  providerBilling(): Promise<Record<string, BillingMode>> {
    return this.billing();
  }

  /** The latest reading of every provider's rate-limit windows (the factory's availability). */
  rateLimitWindows(): RateLimitWindow[] {
    const now = this.now();
    const stored = this.opts.db
      .select()
      .from(rateLimitWindows)
      .all()
      .map((r) => toWindow(r, now));
    const reported = mergeWindows(stored, this.claudeStatuslineWindows(now));
    const estimated = opencodeGoLimitWindows(this.opencodeGoUsage(), now, this.timezone());
    return [...reported, ...estimated].sort(
      (a, b) => a.provider.localeCompare(b.provider) || a.windowId.localeCompare(b.windowId),
    );
  }

  /** Claude windows from Claude Code's status line reading, when it is newer than what is stored. */
  private claudeStatuslineWindows(now: number): RateLimitWindow[] {
    return readClaudeLimits(join(this.home(), CLAUDE_LIMITS_FILE), now);
  }

  /** The CodeDen home `settingsFile` lives in. */
  private home(): string {
    return dirname(this.opts.settingsFile);
  }

  /** Reported costs of OpenCode Go turns, the only records its estimate is computed from. */
  private opencodeGoUsage() {
    return this.opts.db
      .select({
        model: usageLedger.model,
        reportedCostUsd: usageLedger.reportedCostUsd,
        ts: usageLedger.ts,
        updatedAt: usageLedger.updatedAt,
      })
      .from(usageLedger)
      .where(and(like(usageLedger.model, "opencode-go/%"), isNotNull(usageLedger.reportedCostUsd)))
      .all();
  }

  async limits(): Promise<RateLimitsResponse> {
    const home = this.home();
    return {
      windows: this.rateLimitWindows(),
      warnPercent: this.settings().rateLimitWarnPercent,
      billing: await this.billing(),
      claudeStatusline: {
        command: claudeStatuslineCommand(home),
        script: claudeStatuslineScript(home),
      },
    };
  }

  async budgets(): Promise<BudgetsResponse> {
    return { budgets: await this.watch.loadStatuses() };
  }

  /** Raise inbox items for budgets and rate-limit windows that crossed their thresholds. */
  checkAlerts(): Promise<InboxItem[]> {
    return this.watch.check();
  }

  // ---------------------------------------------------------------- internals

  /** Rows as budgets and limits see them: nothing counts while costs are display only. */
  private forLimits(rows: PricedRow[]): PricedRow[] {
    if (!this.settings().costsDisplayOnly) return rows;
    return rows.map((r) => ({ ...r, notionalUsd: r.costUsd }));
  }

  /** `read` at once, for a day or so. */
  private rows(from: string, to: string, projectId?: string): PricedRow[] {
    return atOnce(this.read(from, to, projectId));
  }

  /**
   * The ledger's rows of these days, with the other apps' local usage (reports and CSV only: the
   * budgets, limits and project spend never count it).
   */
  private async withLocal(from: string, to: string): Promise<PricedRow[]> {
    const rows = await inSlices(this.read(from, to));
    const local = this.opts.local?.current() ?? [];
    if (local.length === 0) return rows;
    const timezone = this.timezone();
    const { prices } = this.settings();
    for (const row of local) {
      const priced = priceRow(row, prices, timezone);
      if (priced.day >= from && priced.day <= to) rows.push(priced);
    }
    return rows;
  }

  /** Names of sessions the ledger doesn't know: the other apps' own chats. */
  private localNames(names: ReportNames): ReportNames {
    const local = this.opts.local;
    if (!local) return names;
    return { ...names, session: (id) => names.session(id) ?? local.session(id) };
  }

  /**
   * What was used on the local days `from` to `to`, by one project or all: a row per turn, or a
   * row per day for a turn that ran past midnight (`DayShares`).
   *
   * The ledger is read in pages, in the order of the turns' last reports. A turn that reports
   * meanwhile moves to the end of that order: it may be read twice, and then counts as it was
   * read last.
   */
  private *read(from: string, to: string, projectId?: string): Job<PricedRow[]> {
    const timezone = this.timezone();
    const { prices } = this.settings();
    const began = new Date(this.now()).toISOString();
    const start = dayStart(from, timezone).toISOString();
    const end = dayStart(addDays(to, 1), timezone).toISOString();
    const out: PricedRow[] = [];
    /** The ledger row each of them came from, and where the last reading of a row begins. */
    const origin: number[] = [];
    const latest = new Map<number, number>();
    for (const page of this.pages(start, end, projectId)) {
      yield;
      for (const { updatedAt, rowid, ...row } of page) {
        if (updatedAt >= began) latest.set(rowid, out.length);
        if (dayOf(row.ts, timezone) === dayOf(updatedAt, timezone)) {
          out.push(priceRow(row, prices, timezone));
          origin.push(rowid);
          continue;
        }
        for (const share of this.shares.split(row, updatedAt, prices, timezone)) {
          if (share.day < from || share.day > to) continue;
          out.push(share);
          origin.push(rowid);
        }
        yield;
      }
    }
    if (latest.size === 0) return out;
    return out.filter((_, i) => i >= (latest.get(origin[i] as number) ?? 0));
  }

  /** The turns that began before `end` and last reported at `start` or later, in that order. */
  private *pages(start: string, end: string, projectId?: string): Generator<Page> {
    const { updatedAt, ts } = usageLedger;
    const rowid = sql<number>`${usageLedger}.rowid`;
    let after = { updatedAt: start, ts: "", rowid: 0 };
    for (let from = Date.parse(start); ; from += WINDOW_MS) {
      const isLast = from + WINDOW_MS > this.now();
      const until = new Date(from + WINDOW_MS).toISOString();
      for (;;) {
        const page = this.opts.db
          .select({ ...LEDGER_COLUMNS, rowid })
          .from(usageLedger)
          .where(
            and(
              sql`(${updatedAt}, ${ts}, ${rowid}) > (${after.updatedAt}, ${after.ts}, ${after.rowid})`,
              isLast ? undefined : lt(updatedAt, until),
              // The `+` keeps SQLite on the index by last report: the others hold every earlier
              // turn too.
              sql`+${ts} < ${end}`,
              projectId ? sql`+${usageLedger.projectId} = ${projectId}` : undefined,
            ),
          )
          .orderBy(updatedAt, ts, rowid)
          .limit(PAGE)
          .all();
        after = page.at(-1) ?? after;
        yield page;
        if (page.length < PAGE) break;
      }
      if (isLast) return;
    }
  }

  /** Whole turns with their cost, however many days they took. */
  private turns(where: SQL | undefined): PricedRow[] {
    const { prices } = this.settings();
    const timezone = this.timezone();
    const rows = this.opts.db.select(LEDGER_COLUMNS).from(usageLedger).where(where).all();
    return rows.map(({ updatedAt: _, ...row }) => priceRow(row, prices, timezone));
  }

  /** What a report calls the projects, automations and sessions of its rows. */
  private *names(rows: PricedRow[]): Job<ReportNames> {
    const db = this.opts.db;
    const projectNames = new Map(
      db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((p) => [p.id, p.name]),
    );
    const automationNames = new Map(
      db
        .select({ id: automations.id, name: automations.name })
        .from(automations)
        .all()
        .map((a) => [a.id, a.name]),
    );
    const seen = new Set<string>();
    yield* each(rows, (r) => seen.add(r.sessionId));
    const ids = [...seen];
    const info = new Map<string, { title: string; pr: GitHubPrRef | null }>();
    const merged = new Set<string>();
    for (let i = 0; i < ids.length; i += SESSION_CHUNK) {
      const chunk = ids.slice(i, i + SESSION_CHUNK);
      const { id, title, purpose, pr } = sessions;
      for (const s of db
        .select({ id, title, purpose, pr })
        .from(sessions)
        .where(inArray(id, chunk))
        .all()) {
        info.set(s.id, { title: s.title ?? s.purpose, pr: s.pr ?? null });
        if (s.pr?.state === "merged") merged.add(s.id);
      }
      yield;
      // PR state synced from GitHub wins when the session row has not caught up yet.
      const { sessionId, number, url, title: prTitle } = githubPrs;
      for (const r of db
        .select({ sessionId, number, url, title: prTitle })
        .from(githubPrs)
        .where(and(inArray(sessionId, chunk), eq(githubPrs.state, "merged")))
        .all()) {
        if (!r.sessionId) continue;
        merged.add(r.sessionId);
        const known = info.get(r.sessionId);
        // Count the PR by its number even when the session never recorded it.
        if (known && !known.pr) {
          known.pr = { number: r.number, url: r.url, state: "merged", title: r.title };
        }
      }
      yield;
    }
    return {
      project: (id) => projectNames.get(id) ?? null,
      automation: (id) => automationNames.get(id) ?? null,
      session: (id) => info.get(id) ?? null,
      merged: (id) => merged.has(id),
    };
  }

  private async billing(): Promise<Record<string, BillingMode>> {
    try {
      return (await this.opts.billing?.()) ?? {};
    } catch {
      return {};
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}

/** The newer reading of each provider window wins, so a status line reading can replace a row. */
function mergeWindows(stored: RateLimitWindow[], latest: RateLimitWindow[]): RateLimitWindow[] {
  const byKey = new Map<string, RateLimitWindow>();
  for (const w of [...stored, ...latest]) {
    const key = `${w.provider}\n${w.windowId}`;
    const prev = byKey.get(key);
    if (!prev || Date.parse(w.observedAt) >= Date.parse(prev.observedAt)) byKey.set(key, w);
  }
  return [...byKey.values()];
}

const { threadId: _threadId, ...LEDGER_COLUMNS } = getTableColumns(usageLedger);

/** Ledger rows with when their turns last reported. */
type Page = (LedgerRow & { updatedAt: string; rowid: number })[];

/** Sessions per query. */
const SESSION_CHUNK = 500;
/** Ledger rows per query of a longer read, and the time their last reports span at most. */
const PAGE = 500;
const WINDOW_MS = 31 * 86_400_000;

/** A day's share of a turn can be negative (`DayShares`), what a project spent can't. */
function round(n: number): number {
  return Math.max(0, Math.round(n * 1e6) / 1e6);
}
