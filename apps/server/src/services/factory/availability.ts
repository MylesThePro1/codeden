import type { ProviderIssue, ProviderStatus, RateLimitWindow } from "@codeden/contracts";
import { errorMessage } from "../errors";
import { DETECT_TIMEOUT_MS, type RunnerPort } from "../runner-port";
import { providerLoginCommand } from "../setup/tool-lookup";
import {
  backoffKey,
  type ProviderBackoff,
  type ProviderBackoffStore,
  splitBackoffKey,
} from "./provider-backoffs";

/**
 * Which providers can take new factory work (§10.1, Provider availability). A provider is
 * available unless the runner's `detect()` says it isn't installed, is older than CodeDen runs
 * at all (a `version_unsupported` issue with a `minVersion`) or isn't signed in, its usage
 * service window is `limited` until a reset still ahead, or a factory session on it failed
 * because of the provider. Detection is cached and refreshed in the background every few
 * minutes; a tick never waits for it, and a provider not detected yet counts as available.
 * A detection that could not verify a copy it found is not an absence: it stays available
 * for a person's Retry to surface the real error, and a provider serving sessions now is
 * installed however a fresh detection fails (#123).
 *
 * After such a failure the provider is backed off, and the back-off survives a restart
 * (`provider_backoffs`). A usage limit lasts until its reset, a CLI too old or a failed start a
 * fixed while. A sign-in failure doesn't fix itself on a timer: it lasts until detection reports
 * a different login (signed out and in again, another account or method, a new expiry, a
 * sub-provider newly connected or its credential replaced, #63), until a person asks to try
 * again (Check now, Retry), or the safety re-try every few hours in case detection can't see
 * the change.
 */

/** Why a provider can't take new work, and until when (null: not known). */
export interface Unavailable {
  reason: string;
  until: string | null;
}

const NOT_INSTALLED = "not installed";
/** No copy that runs: found but broken, or detection named no reason. */
const BROKEN = "installed but broken";
const NOT_READY = "not ready";
/** Its service is fine, but none of its models can take factory work now (limits, free, policy). */
export const NO_USABLE_MODEL: Unavailable = {
  reason: "without a model that can run now (at its limit, not free or not allowed here)",
  until: null,
};
/** Why a provider turned off in Settings → Providers can't take new work. */
export const TURNED_OFF: Unavailable = { reason: "turned off in Settings", until: null };
/** Whether the person doesn't have or want the provider at all: nothing is waiting for it. */
export const isAbsent = ({ reason }: Unavailable) =>
  [NOT_INSTALLED, BROKEN, NOT_READY, TURNED_OFF.reason].includes(reason);

/** Whether a provider can run new work now and, when it can't, why and what fixes it. */
export interface ProviderRunnable {
  runnable: boolean;
  /** Why not, as a phrase after its name: "too old (1.5.20, needs 1.5.30+)", "not signed in". */
  reason: string | null;
  /** When it can run again, when known (a usage limit's reset, a failure's back-off). */
  until: string | null;
  /** What detection says, e.g. "Antigravity CLI 1.5.20 is too old (needs 1.5.30+). Update it." */
  detail: string | null;
  /** The fix detection names: install, sign in or upgrade, with the command to run. */
  fix: ProviderIssue["fix"] | null;
  /**
   * One line to show: "Antigravity CLI is too old (1.5.20, needs 1.5.30+): run `agy update`". Null when it can run.
   */
  message: string | null;
}

/** A rate-limit window as the usage service stores it. */
export type RateLimitReading = Pick<
  RateLimitWindow,
  "provider" | "status" | "resetsAt" | "observedAt"
>;

export interface ProviderAvailabilityDeps {
  runner: RunnerPort;
  /**
   * Whether the provider is serving sessions right now (#123): live session state. A provider
   * running sessions is installed however a fresh detection fails, so it is consulted before
   * any absence verdict.
   */
  serving?: (provider: string) => boolean;
  /** Latest rate-limit window of every provider (`UsageService.rateLimitWindows`). */
  rateLimits?: () => RateLimitReading[];
  now: () => Date;
  /** How often detection runs again (default 5 minutes). */
  detectEveryMs?: number;
  /** Where back-offs are kept across restarts (none: in memory only). */
  backoffs?: ProviderBackoffStore;
  log?: (message: string) => void;
}

/** A factory session's failure because of its provider (`providerFailure`). */
export interface ProviderCause extends Unavailable {
  /** Its login needs the user (error kind `auth`): backed off until the login changes. */
  signin?: boolean;
  /**
   * The one model the failure backs off (a usage limit); absent or null: the whole provider
   * (a sign-in failure, a CLI too old), covering every model.
   */
  model?: string | null;
  /** The model itself is down or gone, so another model of the provider can take over at once. */
  modelOnly?: boolean;
}

/** Why a provider can't take new work, with the detection issue that explains it. */
interface Blocked {
  unavailable: Unavailable;
  issue: ProviderIssue | null;
}

/** A `limited` reading without a reset time counts for this long after it was seen. */
const LIMITED_WITHOUT_RESET_MS = 60 * 60_000;
/** A provider that failed to start (or is too old) is skipped for this long, then tried again. */
export const PROVIDER_FAILURE_BACKOFF_MS = 30 * 60_000;
/**
 * A provider that failed to sign in is tried again after this long even when detection sees no
 * new login (some logins, such as an expired token in a credentials file, look the same).
 */
export const SIGNIN_RETRY_MS = 6 * 60 * 60_000;

/**
 * The login detection reports, to tell a new one: signed in, method, account, expiry,
 * the connected sub-providers and the credential fingerprint (#63). The last two catch
 * a same-integration re-login whose method/account/expiry look unchanged: the
 * sub-provider appears in the connected list, or its credential entry was replaced.
 */
function loginOf(status: ProviderStatus | undefined): string | null {
  // A detection that couldn't tell says nothing about the login.
  if (!status || status.loggedIn === null) return null;
  return JSON.stringify([
    status.loggedIn,
    status.authMethod,
    status.account,
    status.loginExpiresAt,
    [...(status.connectedSubProviders ?? [])].sort(),
    status.loginFingerprint ?? null,
  ]);
}

/** The connected sub-providers and credential fingerprint a stored login string carries. */
function snapshotOf(login: string | null): { subs: string[]; fingerprint: string | null } | null {
  if (!login) return null;
  try {
    const parsed = JSON.parse(login) as unknown;
    // A login stored before #63 has no sub-provider/fingerprint elements: adopt the
    // current one as its baseline instead of clearing a back-off on the format change.
    if (!Array.isArray(parsed) || parsed.length < 6 || !Array.isArray(parsed[4])) return null;
    return {
      subs: parsed[4].filter((s): s is string => typeof s === "string"),
      fingerprint: typeof parsed[5] === "string" ? parsed[5] : null,
    };
  } catch {
    return null;
  }
}

export class ProviderAvailability {
  private statuses = new Map<string, ProviderStatus>();
  private checkedAt = 0;
  /** Whether a detection has answered yet; until then nothing is known about any provider. */
  private detected = false;
  private running: Promise<void> | undefined;
  /** Providers and models a factory session failed on, and until when (persisted through `backoffs`). */
  private readonly failures: Map<string, ProviderBackoff>;
  /**
   * When the factory last learned something about each provider: it backed it off, a person
   * asked to check it again, or detection saw a new login (`changedSince`). In memory; a
   * back-off's own time (`failedAt`) survives a restart.
   */
  private readonly changedAt = new Map<string, number>();
  /** When a person last asked to check every provider again. */
  private recheckedAllAt = 0;

  constructor(private readonly deps: ProviderAvailabilityDeps) {
    this.failures = deps.backoffs?.all() ?? new Map();
  }

  /**
   * Start detecting again in the background when the last detection is older than the interval.
   * Never waits: a tick uses what is known, and the result counts from the next tick.
   */
  refresh(): void {
    if (this.running || !this.deps.runner.isConnected()) return;
    const now = this.deps.now().getTime();
    if (now - this.checkedAt < (this.deps.detectEveryMs ?? 5 * 60_000)) return;
    this.checkedAt = now;
    this.running = this.detect().finally(() => {
      this.running = undefined;
    });
  }

  /**
   * Detect now and wait for it (joining one already running), whatever the interval: for a
   * person's action, such as Retry right after signing in or updating a CLI.
   */
  async detectNow(): Promise<void> {
    if (!this.running) {
      if (!this.deps.runner.isConnected()) return;
      this.checkedAt = this.deps.now().getTime();
      this.running = this.detect().finally(() => {
        this.running = undefined;
      });
    }
    await this.running;
  }

  /**
   * Whether providers have been detected at all. The first time, detects and waits for it up to
   * `waitMs` (a tool list shouldn't call every provider ready before anyone looked); afterwards
   * answers at once and refreshes in the background like a tick does.
   */
  async ensureDetected(waitMs = 5_000): Promise<boolean> {
    if (this.detected) {
      this.refresh();
      return true;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([this.detectNow(), timeout]);
    clearTimeout(timer);
    return this.detected;
  }

  private async detect(): Promise<void> {
    try {
      const res = await this.deps.runner.request(
        { name: "provider.detect", refreshModels: false },
        DETECT_TIMEOUT_MS,
      );
      const next = new Map(res.statuses.map((s) => [s.providerId, s]));
      // A login that differs from the last detection's: the provider was signed in (again).
      const now = this.deps.now().getTime();
      for (const [provider, status] of next) {
        const before = loginOf(this.statuses.get(provider));
        const after = loginOf(status);
        if (before !== null && after !== null && before !== after)
          this.changedAt.set(provider, now);
      }
      this.statuses = next;
      this.detected = true;
      this.noticeLogins();
    } catch (error) {
      // Tried again next interval; what was known stays.
      this.deps.log?.(`factory: provider detection failed: ${errorMessage(error)}`);
    }
  }

  /**
   * After a detection: a provider backed off for its sign-in whose login is now different (it
   * was signed out and in again, another account, a new expiry) can take new work again. The
   * first login seen after a failure detection hadn't seen yet is the one to compare with.
   *
   * A sub-provider back-off (#61/#74) ends only for its own sub-provider: a fresh detection
   * showing it newly connected, or its credential fingerprint replaced by signing in
   * again (#63), even when the rest of the login string looks the same. Another
   * sub-provider appearing, or an identical detection, leaves it in place.
   */
  private noticeLogins(): void {
    for (const [key, backoff] of [...this.failures]) {
      if (!backoff.signin || !this.failures.has(key)) continue;
      const { provider, model: sub } = splitBackoffKey(key);
      const status = this.statuses.get(provider);
      const login = loginOf(status);
      if (login === null || !status || login === backoff.login) continue;
      const before = snapshotOf(backoff.login);
      if (backoff.login === null || before === null) {
        this.setFailure(key, { ...backoff, login });
        continue;
      }
      if (!sub) {
        this.deps.log?.(`factory: ${provider} has a new login; new work can use it again`);
        this.clearSignin(provider);
        continue;
      }
      const connected = status.connectedSubProviders ?? [];
      const newlyConnected = connected.includes(sub) && !before.subs.includes(sub);
      const fingerprintChanged =
        Boolean(status.loginFingerprint) && status.loginFingerprint !== before.fingerprint;
      if (status.loggedIn && connected.includes(sub) && (newlyConnected || fingerprintChanged)) {
        this.deps.log?.(`factory: ${provider} (${sub}) has a new login; new work can use it again`);
        this.clearFailure(key);
      }
    }
  }

  /**
   * A factory session failed because of its provider or model: skip it for new work until
   * `until` (a usage limit's reset), a fixed while when that isn't known, or, for a sign-in
   * failure, until its login changes (see the class). With `model`, only that model is
   * skipped (a sub-provider name, as a sign-in failure carries, skips every model under it):
   * another model of the provider can still take work.
   */
  markFailed(
    provider: string,
    reason: string,
    until: string | null,
    signin = false,
    model?: string | null,
  ): void {
    const now = this.deps.now();
    // A sign-in failure with no model (or one naming no sub-provider) is the provider's;
    // with a sub-provider model (`openai`, from `providerFailure`) it is that sub-provider's
    // alone, so other sub-providers' models on the same provider keep working.
    const key = backoffKey({ provider, model });
    this.changedAt.set(provider, now.getTime());
    if (signin) {
      this.setFailure(key, {
        reason,
        until: new Date(now.getTime() + SIGNIN_RETRY_MS).toISOString(),
        signin: true,
        login: loginOf(this.statuses.get(provider)),
        failedAt: now.toISOString(),
      });
      return;
    }
    this.setFailure(key, {
      reason,
      until: until ?? new Date(now.getTime() + PROVIDER_FAILURE_BACKOFF_MS).toISOString(),
      signin: false,
      login: null,
      failedAt: now.toISOString(),
    });
  }

  /**
   * A person asks to try again (Check now, Retry): the sign-in back-off of `provider` (or of
   * every provider) ends, and providers are detected again in the background. The next failure
   * backs it off again.
   */
  recheck(provider?: string): void {
    if (provider === undefined) {
      for (const key of [...this.failures.keys()]) {
        if (this.failures.get(key)?.signin) this.clearFailure(key);
      }
    } else this.clearSignin(provider);
    const now = this.deps.now().getTime();
    if (provider === undefined) this.recheckedAllAt = now;
    else this.changedAt.set(provider, now);
    this.checkedAt = 0;
    this.refresh();
  }

  /**
   * Whether the factory learned something about `provider` at or after `at`: it backed the
   * provider (or one of its models) off, a person asked to check it again (Check now, Retry), or
   * detection saw a new login. A provider failure from before then says nothing new about the
   * provider now.
   */
  changedSince(provider: string, at: string): boolean {
    const since = Date.parse(at);
    const failedAt = this.keysOf(provider)
      .map((key) => this.failures.get(key)?.failedAt)
      .filter((t): t is string => Boolean(t))
      .sort()
      .at(-1);
    const times = [
      this.changedAt.get(provider) ?? 0,
      this.recheckedAllAt,
      failedAt ? Date.parse(failedAt) : 0,
    ];
    return times.some((t) => t > 0 && t >= since);
  }

  /** The keys of a provider's back-offs: the provider's own and each of its models'. */
  private keysOf(provider: string): string[] {
    return [...this.failures.keys()].filter(
      (key) => key === provider || key.startsWith(`${provider}::`),
    );
  }

  /** End every sign-in back-off of a provider (the login changed, or a person asked). */
  private clearSignin(provider: string): void {
    for (const key of this.keysOf(provider)) {
      if (this.failures.get(key)?.signin) this.clearFailure(key);
    }
  }

  private setFailure(key: string, backoff: ProviderBackoff): void {
    this.failures.set(key, backoff);
    this.deps.backoffs?.put(splitBackoffKey(key), backoff);
  }

  private clearFailure(key: string): void {
    this.failures.delete(key);
    this.deps.backoffs?.remove(splitBackoffKey(key));
  }

  /**
   * Why `provider` (or one of its models, with `model`) can't take new work now, or null when
   * it can. Without a model, only a back-off of the whole provider counts.
   */
  unavailable(
    provider: string,
    opts: { remote?: boolean; model?: string | null } = {},
  ): Unavailable | null {
    return this.check(provider, { ...opts, ignoreFailures: false })?.unavailable ?? null;
  }

  /**
   * Whether `provider` (or one of its models, with `model`) can run new work now and, when it
   * can't, why, until when, and the fix detection names (the issue's message and command). `name`
   * is the provider's name for the message ("Antigravity CLI"). `ignoreFailures` leaves out the
   * back-off after a factory session failed on it (a person's own Retry decides for itself).
   */
  runnable(
    provider: string,
    name = provider,
    opts: { ignoreFailures?: boolean; remote?: boolean; model?: string | null } = {},
  ): ProviderRunnable {
    const found = this.check(provider, opts);
    if (!found) {
      return { runnable: true, reason: null, until: null, detail: null, fix: null, message: null };
    }
    const { unavailable: u, issue } = found;
    const fix = issue?.fix ?? null;
    return {
      runnable: false,
      reason: u.reason,
      until: u.until,
      detail: issue?.message ?? null,
      fix,
      message: `${unavailableText(name, u)}${fix ? `: run \`${fix.command}\`` : ""}`,
    };
  }

  /**
   * The back-off that applies to a target: its model's first, then the sub-provider a slash
   * model names (`openai/gpt-…` → `openai`: one credential serves every model under it), else
   * the provider's own.
   */
  private failureFor(
    provider: string,
    model: string | null | undefined,
  ): { key: string; backoff: ProviderBackoff } | null {
    const sub = model?.includes("/") ? model.slice(0, model.indexOf("/")) : undefined;
    const keys = [
      backoffKey({ provider, model }),
      ...(sub ? [backoffKey({ provider, model: sub })] : []),
      provider,
    ];
    for (const key of keys) {
      const backoff = this.failures.get(key);
      if (backoff) return { key, backoff };
    }
    return null;
  }

  /** Why `provider` can't take new work, with the detection issue that explains it, if any. */
  private check(
    provider: string,
    opts: { ignoreFailures?: boolean; remote?: boolean; model?: string | null } = {},
  ): Blocked | null {
    const remote = opts.remote ?? false;
    const now = this.deps.now().getTime();
    // Remote keys have their own login and quota. Preserve failures seen on actual turns.
    const status = remote ? undefined : this.statuses.get(provider);
    const issue = (...codes: ProviderIssue["code"][]) =>
      status?.issues.find((i) => codes.includes(i.code)) ?? null;
    const because = (reason: string, found: ProviderIssue | null, until: string | null = null) => ({
      unavailable: { reason, until },
      issue: found,
    });
    if (status && !status.installed && !this.deps.serving?.(provider)) {
      // Absence only when detection found no copy at all. A copy that exists but does not run
      // is "installed but broken" (its issue says why), never "not installed" (#123).
      const found = issue("not_installed", "broken_install");
      return because(
        found?.code === "broken_install"
          ? BROKEN
          : found?.code === "not_installed"
            ? NOT_INSTALLED
            : NOT_READY,
        found,
      );
    }
    const tooOld = status?.issues.find((i) => i.code === "version_unsupported" && i.minVersion);
    if (tooOld) {
      const version = status?.version ?? "unknown version";
      return because(`too old (${version}, needs ${tooOld.minVersion}+)`, tooOld);
    }
    if (status && status.loggedIn === false) {
      return because("not signed in", issue("not_logged_in"));
    }
    const limited = remote ? undefined : this.limitedUntil(provider, now);
    if (limited !== undefined) return because("at its usage limit", null, limited);
    if (opts.ignoreFailures) return null;
    const failed = this.failureFor(provider, opts.model);
    if (failed && Date.parse(failed.backoff.until) > now) {
      const { backoff } = failed;
      if (!backoff.signin) return because(backoff.reason, null, backoff.until);
      // Until its login changes: no time to show, and signing in is the fix.
      const command = providerLoginCommand(provider);
      return because(
        backoff.reason,
        command
          ? {
              code: "not_logged_in",
              message: "A factory session failed to sign in. Sign in again.",
              fix: { kind: "login", command },
            }
          : null,
      );
    }
    if (failed) this.clearFailure(failed.key);
    return null;
  }

  /**
   * When the provider's limited windows reset (the latest of them), undefined when none is
   * limited now, null when one is limited without a known reset.
   */
  private limitedUntil(provider: string, now: number): string | null | undefined {
    let latest: string | undefined;
    let unknown = false;
    for (const w of this.deps.rateLimits?.() ?? []) {
      if (w.provider !== provider || w.status !== "limited") continue;
      if (w.resetsAt) {
        const at = Date.parse(w.resetsAt);
        if (at > now && (latest === undefined || at > Date.parse(latest))) latest = w.resetsAt;
      } else if (now - Date.parse(w.observedAt) < LIMITED_WITHOUT_RESET_MS) {
        unknown = true;
      }
    }
    return latest ?? (unknown ? null : undefined);
  }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "until Tue 06:00" (local time), or "" when the time isn't known. */
export function untilText(until: string | null): string {
  if (!until) return "";
  const d = new Date(until);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return ` until ${WEEKDAYS[d.getDay()]} ${hh}:${mm}`;
}

/** "Codex is at its usage limit until Tue 06:00". */
export function unavailableText(name: string, u: Unavailable): string {
  return `${name} is ${u.reason}${untilText(u.until)}`;
}

/** The earliest known time any of these becomes available again (null: none known). */
export function earliestUntil(list: readonly Unavailable[]): string | null {
  const times = list.map((u) => u.until).filter((t): t is string => t !== null);
  return times.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}
