import { homedir } from "node:os";
import {
  PI_RPC_MISSING_MESSAGE,
  PI_UPGRADE_COMMAND,
  piAgentDir,
  readPiDefaultModel,
} from "@codeden/providers";
import { base, type CheckEnv, type CheckResult, installFix } from "./check-base";
import { loginFix, lookupTool, runDetail } from "./tool-lookup";

/**
 * A working `pi`, then whether its RPC mode and extension support exist (`--help`), then
 * `pi auth check` for the model the user picked in Pi's settings. Pi may also be signed in
 * through an environment key, which it reports as "invalid", so only exit 1 counts as signed
 * out. Sign-in is always user-initiated.
 */
export async function checkPi({
  locate,
  shell,
  platform,
  exec,
  userHome,
  env,
}: CheckEnv): Promise<CheckResult> {
  const tool = await lookupTool(locate, "pi", base("pi"), {
    message: "Pi is not installed",
    fix: installFix("pi", platform),
  });
  if (!tool.found) return tool.result;
  const installed = {
    ...base("pi"),
    ...tool.extra,
    installed: true,
    version: tool.version,
    executablePath: tool.path,
  };
  const help = await exec(tool.path, ["--help"], { timeoutMs: 5_000 });
  const helpText = `${help.stdout}\n${help.stderr}`;
  if (help.code !== 0 || !/--mode\b/.test(helpText) || !/--extension\b/.test(helpText)) {
    return {
      ...installed,
      state: "missing",
      message: PI_RPC_MISSING_MESSAGE,
      fix: { kind: "upgrade", command: PI_UPGRADE_COMMAND },
    };
  }
  const login = loginFix("pi", shell, tool.path);
  const startup = readPiDefaultModel(piAgentDir(userHome ?? homedir(), env ?? process.env));
  if (!startup?.provider && !startup?.model) {
    return {
      ...installed,
      state: "warning",
      message: "Could not confirm Pi's sign-in: no startup model is set in Pi",
      fix: login,
    };
  }
  const args = ["auth", "check", "--json"];
  if (startup.provider) args.push("--provider", startup.provider);
  if (startup.model) args.push("--model", startup.model);
  const run = await exec(tool.path, args, { timeoutMs: 10_000 });
  const authMethod = startup.provider ?? null;
  if (run.code === 0) {
    return {
      ...installed,
      loggedIn: true,
      authMethod,
      state: "ok",
      message: startup.provider ? `Signed in (${startup.provider})` : "Signed in",
    };
  }
  if (run.code === 1) {
    return {
      ...installed,
      loggedIn: false,
      authMethod,
      state: "missing",
      message: "Not signed in to Pi",
      fix: login,
    };
  }
  // 2: Pi says "invalid" (it does for working environment keys too), or the command failed.
  return {
    ...installed,
    authMethod,
    state: "warning",
    message: "Could not confirm Pi's sign-in",
    detail: runDetail("pi auth check", run),
    fix: login,
  };
}
