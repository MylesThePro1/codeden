import type {
  IssueTracker,
  Project,
  TrackerRegistry as TrackerRegistryPort,
} from "@codeden/contracts";
import type { GithubService } from "../github/github-service";
import { GithubIssueTracker } from "./github-issue-tracker";

/**
 * Resolves each project to its tracker adapter (#180, mirroring upstream #720). This is the
 * one place that knows which tracker kind maps to which adapter; everything else reads the
 * port's capability flags. A project with no adapter gets null and callers skip issue work.
 */
export class TrackerRegistry implements TrackerRegistryPort {
  private readonly adapters = new Map<string, IssueTracker>();

  constructor(
    private readonly deps: {
      /** The projects as they are now (a project can move repositories or change kind). */
      projects: () => Project[];
      github: GithubService;
    },
  ) {}

  forProjectId(projectId: string): IssueTracker | null {
    const project = this.deps.projects().find((p) => p.id === projectId);
    return project ? this.forProject(project) : null;
  }

  forProject(project: { id: string }): IssueTracker | null {
    const known = this.deps.projects().find((p) => p.id === project.id);
    if (known?.kind !== "github") return null;
    let adapter = this.adapters.get(known.id);
    if (!adapter) {
      adapter = new GithubIssueTracker(this.deps.github, known.id);
      this.adapters.set(known.id, adapter);
    }
    return adapter;
  }
}
