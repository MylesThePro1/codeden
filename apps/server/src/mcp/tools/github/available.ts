import { tracksWork } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import type { ToolAvailabilityContext } from "../../define";

/**
 * Issue, pull request and evidence tools are listed only for callers in a project that has them
 * (`tracksWork`, §9): one on GitHub, or a factory whose work is kept on this computer. Without a
 * caller context they stay listed.
 */
export function inTrackedProject(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!caller) return true;
  if (!caller.projectId) return false;
  try {
    return tracksWork(services.projects.get(caller.projectId));
  } catch {
    return false;
  }
}

/** Listed only in a project on GitHub. */
export function inGithubProject(services: AppServices, caller?: ToolAvailabilityContext): boolean {
  if (!caller) return true;
  if (!inTrackedProject(services, caller) || !caller.projectId) return false;
  return services.projects.get(caller.projectId).kind === "github";
}
