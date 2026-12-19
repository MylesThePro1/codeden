import {
  isSupportedKiroVersion,
  KIRO_MIN_VERSION,
  KIRO_UPGRADE_COMMAND,
  kiroLogin,
  kiroTooOldMessage,
} from "@codeden/providers";
import { base, type CheckEnv, type CheckResult, installFix } from "./check-base";
import { loginFix, lookupTool } from "./tool-lookup";

/** Check only the CLI's exit status and login method. Sign-in is always user-initiated. */
export async function checkKiro({ locate, shell, platform, exec }: CheckEnv): Promise<CheckResult> {
  const tool = await lookupTool(
    locate,
    "kiro-cli",
    base("kiro"),
    { message: "Kiro CLI is not installed", fix: installFix("kiro", platform) },
    { minVersion: KIRO_MIN_VERSION },
  );
  if (!tool.found) return tool.result;
  const installed = {
    ...base("kiro"),
    ...tool.extra,
    installed: true,
    version: tool.version,
    executablePath: tool.path,
  };
  if (!isSupportedKiroVersion(tool.version)) {
    return {
      ...installed,
      state: "missing",
      message: kiroTooOldMessage(tool.version),
      fix: { kind: "upgrade", command: KIRO_UPGRADE_COMMAND },
    };
  }
  const login = loginFix("kiro", shell, tool.path);
  const auth = kiroLogin(await exec(tool.path, ["whoami"], { timeoutMs: 10_000 }));
  if (auth.loggedIn === null) {
    return {
      ...installed,
      authMethod: auth.authMethod,
      state: "warning",
      message: "Could not confirm the Kiro CLI login",
      fix: login,
    };
  }
  if (!auth.loggedIn) {
    return {
      ...installed,
      loggedIn: false,
      state: "missing",
      message: "Not signed in to Kiro CLI",
      fix: login,
    };
  }
  return {
    ...installed,
    loggedIn: true,
    authMethod: auth.authMethod,
    account: auth.account,
    state: "ok",
    message: "Signed in",
  };
}
