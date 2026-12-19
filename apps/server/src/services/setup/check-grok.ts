import { grokLogin, grokVersion } from "@codeden/providers";
import { base, type CheckEnv, type CheckResult, installFix } from "./check-base";
import { loginFix, lookupTool } from "./tool-lookup";

/**
 * Check `grok` and what is known about its login. Grok keeps its sign-in itself: CodeDen reads
 * only whether `XAI_API_KEY` is set (never its value) or Grok's own login file exists, so an
 * unconfirmed login is a warning with the sign-in command, not a claim that it is signed out.
 */
export async function checkGrok({
  locate,
  shell,
  platform,
  env,
  userHome,
}: CheckEnv): Promise<CheckResult> {
  const tool = await lookupTool(
    locate,
    "grok",
    base("grok"),
    {
      message: "Grok Build is not installed",
      fix: installFix("grok", platform),
    },
    { validate: (command) => grokVersion(command) },
  );
  if (!tool.found) return tool.result;
  const installed = {
    ...base("grok"),
    ...tool.extra,
    installed: true,
    version: tool.version,
    executablePath: tool.path,
  };
  const auth = grokLogin(env ?? process.env, userHome);
  if (auth.loggedIn === null) {
    return {
      ...installed,
      state: "warning",
      message: "Could not confirm the Grok Build login",
      detail: "Run `grok login` if a session asks you to sign in.",
      fix: loginFix("grok", shell, tool.path),
    };
  }
  return {
    ...installed,
    loggedIn: true,
    authMethod: auth.authMethod,
    state: "ok",
    message: auth.authMethod === "xai_api_key" ? "Signed in with XAI_API_KEY" : "Signed in",
  };
}
