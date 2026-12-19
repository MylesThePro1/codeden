import { base, type CheckEnv, type CheckResult, installFix } from "./check-base";
import { lookupTool } from "./tool-lookup";

/**
 * fx's login has no documented, machine-readable status, so this checks only that the CLI
 * is installed. A session that needs a login says how to sign in.
 */
export async function checkFx({ locate, platform }: CheckEnv): Promise<CheckResult> {
  const tool = await lookupTool(
    locate,
    "fx",
    base("fx"),
    { message: "fx is not installed", fix: installFix("fx", platform) },
  );
  if (!tool.found) return tool.result;
  return {
    ...base("fx"),
    ...tool.extra,
    installed: true,
    version: tool.version,
    executablePath: tool.path,
    state: "ok",
    message: "Installed",
  };
}
