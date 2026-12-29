import { MODEL_RETIRED_CODE, type ProviderStatus, type Session } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { ProviderAvailability, type ProviderCause } from "../src/services/factory/availability";
import { providerFailure, skipProvider } from "../src/services/factory/provider-failure";
import { FactorySessions } from "../src/services/factory/sessions";

const now = Date.parse("2026-12-13T12:00:00.000Z");
const until = (ms: number) => new Date(now + ms).toISOString();

const availability = (clock: () => number) =>
  new ProviderAvailability({
    runner: { isConnected: () => false } as never,
    now: () => new Date(clock()),
  });

/** The cause `providerFailure` reads from a session whose last turn failed with `kind`. */
function failedSession(
  model: string | null,
  kind: string,
  code?: string,
  retryAt?: string,
): ProviderCause {
  const s = { id: "s1", status: "idle", provider: "opencode", model } as Session;
  const repo = {
    rootTurnIds: () => ["u1"],
    turn: () => ({
      status: "failed",
      completedAt: until(0),
      error: {
        kind,
        message: "failed",
        ...(code ? { code } : {}),
        ...(retryAt ? { retryAt } : {}),
      },
    }),
  } as never;
  const cause = providerFailure(repo, { find: () => undefined } as never, s);
  if (!cause) throw new Error("no provider failure");
  return cause;
}

describe("ProviderAvailability per model", () => {
  it("backs off every model in a rate-limited service until its reset", () => {
    const a = availability(() => now);
    const cause = failedSession("opencode-go/alpha", "usage_limit", undefined, until(60_000));
    expect(cause).toMatchObject({ model: "opencode-go", until: until(60_000) });
    a.markFailed("opencode", cause.reason, cause.until, cause.signin, cause.model);

    expect(a.unavailable("opencode", { model: "opencode-go/alpha" })).toMatchObject({
      reason: "at its usage limit",
      until: until(60_000),
    });
    // The Go allowance is shared across its models, but Zen is a separate service.
    expect(a.unavailable("opencode", { model: "opencode-go/beta" })).toMatchObject({
      reason: "at its usage limit",
      until: until(60_000),
    });
    expect(a.unavailable("opencode", { model: "opencode/zen-model" })).toBeNull();
  });

  it("treats an unavailable model endpoint as that model's failure, not the provider's", () => {
    expect(failedSession("opencode-go/muse-ember-1.1-free", "endpoint_unavailable")).toEqual({
      reason: "endpoint unavailable",
      until: null,
      model: "opencode-go/muse-ember-1.1-free",
      modelOnly: true,
    });
  });

  it("sets a retired model aside for a day while the provider's other models keep working", () => {
    let clock = now;
    const a = availability(() => clock);
    const retired = "opencode-go/subq-savant-1.4-free";
    const cause = failedSession(retired, "endpoint_unavailable", MODEL_RETIRED_CODE);
    expect(cause).toEqual({
      reason: "retired by its service",
      until: until(24 * 60 * 60_000),
      model: retired,
      modelOnly: true,
    });
    a.markFailed("pi", cause.reason, cause.until, cause.signin, cause.model);
    clock = now + 23 * 60 * 60_000;
    expect(a.unavailable("pi", { model: retired })).toMatchObject({ reason: cause.reason });
    expect(a.unavailable("pi", { model: "opencode-go/beam-contributor" })).toBeNull();
    expect(a.unavailable("pi")).toBeNull();
  });

  it("counts a reviewer's dead model without skipping the provider for the item", () => {
    expect(skipProvider({}, null, until(60_000), new Date(now))).toEqual({
      reviewer_provider_failed_1: until(0),
    });
    expect(skipProvider({}, "pi", until(60_000), new Date(now))).toEqual({
      reviewer_skip_pi: until(60_000),
      reviewer_provider_failed_1: until(0),
    });
  });

  it("scopes a sign-in failure to the model's sub-provider, not the whole provider", () => {
    const clock = now;
    const a = availability(() => clock);
    // An OpenCode model names its credential's owner: "openai/gpt-…" needs OpenAI's login,
    // while "anthropic/…" models keep working on theirs.
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })?.reason).toBe(
      "not signed in",
    );
    expect(a.unavailable("opencode", { model: "openai/gpt-other" })?.reason).toBe("not signed in");
    expect(a.unavailable("opencode", { model: "anthropic/claude" })).toBeNull();
    expect(a.unavailable("opencode")).toBeNull();
  });

  it("keeps a sign-in failure provider-wide when the model names no sub-provider", () => {
    expect(failedSession("gpt-5.5", "auth")).toMatchObject({
      reason: "not signed in",
      model: null,
    });
    expect(failedSession(null, "auth")).toMatchObject({ reason: "not signed in", model: null });
  });

  it("scopes a sign-in failure to the sub-provider a slash model names", () => {
    expect(failedSession("openai/gpt-6.1-terra-healthcare", "auth")).toMatchObject({
      reason: "not signed in",
      signin: true,
      model: "openai",
    });
  });

  it("keeps a provider-wide back-off covering every model", () => {
    const clock = now;
    const a = availability(() => clock);
    a.markFailed("opencode", "not signed in", until(60_000), true);
    expect(a.unavailable("opencode", { model: "opencode/x" })?.reason).toBe("not signed in");
    expect(a.unavailable("opencode", { model: "opencode-go/x" })?.reason).toBe("not signed in");
    // A person retrying ends a sign-in back-off for the whole provider.
    a.recheck("opencode");
    expect(a.unavailable("opencode", { model: "opencode/x" })).toBeNull();
  });
});

/** An OpenCode detection as the runner reports it (only the fields availability reads). */
function opencodeStatus(over: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    providerId: "opencode",
    installed: true,
    version: "2.2.7",
    executablePath: "/bin/opencode",
    loggedIn: true,
    authMethod: "credentials",
    account: "anthropic",
    loginExpiresAt: null,
    supported: true,
    issues: [],
    checkedAt: new Date(now).toISOString(),
    ...over,
  } as ProviderStatus;
}

/** Availability driven by a fake runner whose detection the test swaps between rounds. */
function fakeRunnerAvailability(clock: () => number, serving = false) {
  let status = opencodeStatus({ connectedSubProviders: ["anthropic"] });
  const a = new ProviderAvailability({
    runner: {
      isConnected: () => true,
      request: async () => ({ statuses: [status] }),
    } as never,
    now: () => new Date(clock()),
    serving: () => serving,
  });
  return {
    a,
    setStatus: (next: ProviderStatus) => {
      status = next;
    },
  };
}

// #63: re-running `opencode auth login` for the same integration can leave the login
// string (signed-in, method, account, expiry) unchanged, so the sign-in back-off must
// still end when a fresh detection shows that sub-provider connected.
describe("sign-in back-off clears on a fresh detection (#63)", () => {
  it("clears a sub-provider back-off when detection newly shows it connected, login string unchanged", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    await a.detectNow();
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })).toMatchObject({
      reason: "not signed in",
    });
    // Same loggedIn/authMethod/account/expiry as at failure; only the connected
    // sub-providers changed (openai signed in again).
    setStatus(opencodeStatus({ connectedSubProviders: ["anthropic", "openai"] }));
    await a.detectNow();
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })).toBeNull();
  });

  it("keeps the back-off when a fresh detection is identical to the one at failure", async () => {
    const { a } = fakeRunnerAvailability(() => now);
    await a.detectNow();
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    await a.detectNow();
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })).toMatchObject({
      reason: "not signed in",
    });
  });

  it("keeps a sub-provider's back-off when only another sub-provider appears", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    await a.detectNow();
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    setStatus(opencodeStatus({ connectedSubProviders: ["anthropic", "google"] }));
    await a.detectNow();
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })).toMatchObject({
      reason: "not signed in",
    });
    expect(a.unavailable("opencode", { model: "google/gemini" })).toBeNull();
  });

  it("clears a sub-provider back-off when its credential fingerprint changes on re-login", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    setStatus(
      opencodeStatus({
        account: "openai",
        connectedSubProviders: ["openai"],
        loginFingerprint: "credential-h1",
      }),
    );
    await a.detectNow();
    a.markFailed("opencode", "not signed in", until(60_000), true, "openai");
    setStatus(
      opencodeStatus({
        account: "openai",
        connectedSubProviders: ["openai"],
        loginFingerprint: "credential-h2",
      }),
    );
    await a.detectNow();
    expect(a.unavailable("opencode", { model: "openai/gpt-6.1-terra-healthcare" })).toBeNull();
  });
});

// #123: a detection failure is not evidence of absence. Only a binary absent from every
// lookup path counts as not installed; a copy found but unverified (or a probe that
// failed) surfaces its real error and stays runnable, and a provider serving sessions
// is installed however a fresh detection fails.
describe("detection failures are not absence (#123)", () => {
  const notInstalled = () =>
    opencodeStatus({
      installed: false,
      version: null,
      executablePath: null,
      loggedIn: null,
      supported: false,
      connectedSubProviders: undefined,
      issues: [
        {
          code: "not_installed",
          message: "OpenCode is not installed (no `opencode` on PATH or in its install folder).",
          fix: { kind: "install", command: "npm install -g @opencode/cli" },
        },
      ],
    });

  it("(a) no binary anywhere: accurate not-installed", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    setStatus(notInstalled());
    await a.detectNow();
    expect(a.runnable("opencode", "OpenCode")).toMatchObject({
      runnable: false,
      reason: "not installed",
    });
  });

  it("a found-but-broken binary is 'installed but broken', never 'not installed'", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    setStatus(
      opencodeStatus({
        installed: false,
        version: null,
        executablePath: null,
        loggedIn: null,
        supported: false,
        issues: [
          {
            code: "broken_install",
            message: "OpenCode is installed but broken: `/bin/opencode` exited with code 1.",
            fix: { kind: "install", command: "npm install -g @opencode/cli" },
          },
        ],
      }),
    );
    await a.detectNow();
    const runnable = a.runnable("opencode", "OpenCode");
    expect(runnable.runnable).toBe(false);
    expect(runnable.reason).toBe("installed but broken");
    expect(runnable.message).not.toContain("is not installed");
  });

  it("(b) binary present, health/probe check failed: retry offered, not 'not installed'", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now);
    // The binary runs and answers `--version`, but the probe of its private server failed
    // (wedged or timed out): detection reports the real failure with `loggedIn: null`.
    setStatus(
      opencodeStatus({
        loggedIn: null,
        authMethod: null,
        account: null,
        connectedSubProviders: undefined,
        issues: [
          {
            code: "detect_failed",
            message: "Could not read OpenCode's providers: OpenCode did not answer within 20000ms",
          },
        ],
      }),
    );
    await a.detectNow();
    expect(a.runnable("opencode", "OpenCode").runnable).toBe(true);
  });

  it("(c) serving sessions: never 'not installed', even if a fresh detection fails", async () => {
    const { a, setStatus } = fakeRunnerAvailability(() => now, true);
    setStatus(notInstalled());
    await a.detectNow();
    expect(a.runnable("opencode", "OpenCode").runnable).toBe(true);
    expect(a.unavailable("opencode")).toBeNull();
  });
});

// #61/#58: a model the runner lists as unavailable (its sub-provider is not connected)
// is skipped for factory work while models under connected sub-providers stay usable.
describe("FactorySessions per-model availability (#61)", () => {
  it("reports a listed unavailable model and leaves connected ones usable", () => {
    const a = availability(() => now);
    const sessions = new FactorySessions({
      sessions: {} as never,
      repo: {} as never,
      runner: {
        providers: () => [
          {
            id: "opencode",
            displayName: "OpenCode",
            capabilities: {},
            models: [
              { id: "anthropic/claude", label: "Claude", efforts: [] },
              {
                id: "openai/gpt-6.1-terra-healthcare",
                label: "GPT-6.1 Terra Healthcare",
                efforts: [],
                unavailable: {
                  reason: "openai is not connected in OpenCode",
                  fixCommand: "opencode auth login",
                },
              },
            ],
          },
        ],
      } as never,
      availability: a,
      disabled: () => [],
    });
    expect(sessions.modelUnavailable("opencode", "openai/gpt-6.1-terra-healthcare")).toMatchObject({
      reason: "openai is not connected in OpenCode",
    });
    expect(sessions.modelUnavailable("opencode", "anthropic/claude")).toBeNull();
    expect(sessions.modelUnavailable("opencode", null)).toBeNull();
  });
});
