import type {
  IssueTracker,
  Project,
  TrackerRegistry as TrackerRegistryPort,
} from "@codeden/contracts";
import type { AzureDevOpsService } from "../forges/azure/service";
import type { GithubService } from "../github/github-service";
import { AzureDevOpsIssueTracker } from "./azure-issue-tracker";
import { GithubIssueTracker } from "./github-issue-tracker";

interface CachedTracker {
  /** The project kind the adapter was made for; a project that changes kind gets a new one. */
  kind: Project["kind"];
  adapter: IssueTracker;
}

/**
 * Resolves each project to its tracker adapter (#180, mirroring upstream #720). This is the
 * one place that knows which tracker kind maps to which adapter; everything else reads the
 * port's capability flags. A project with no adapter gets null and callers skip issue work.
 *
 * A project's forge is not stored on the project: Azure projects keep `kind: "local"` with an
 * Azure `origin` (the read-only forge slice, #265), so resolving one runs git once and the
 * adapter is cached after that.
 */
export class TrackerRegistry implements TrackerRegistryPort {
  private readonly adapters = new Map<string, CachedTracker>();

  constructor(
    private readonly deps: {
      /** The projects as they are now (a project can move repositories or change kind). */
      projects: () => Project[];
      github?: GithubService;
      azure?: AzureDevOpsService;
    },
  ) {}

  async forProjectId(projectId: string): Promise<IssueTracker | null> {
    const project = this.deps.projects().find((p) => p.id === projectId);
    return project ? this.forProject(project) : null;
  }

  async forProject(project: { id: string }): Promise<IssueTracker | null> {
    const known = this.deps.projects().find((p) => p.id === project.id);
    if (!known) return null;
    const cached = this.adapters.get(known.id);
    if (cached && cached.kind === known.kind) return cached.adapter;
    if (known.kind === "github") {
      if (!this.deps.github) return null;
      return this.remember(known, new GithubIssueTracker(this.deps.github, known.id));
    }
    if (!this.deps.azure) return null;
    const repo = await this.deps.azure.repoForProject(known);
    if (!repo) return null;
    return this.remember(known, new AzureDevOpsIssueTracker(this.deps.azure, known));
  }

  private remember(project: Project, adapter: IssueTracker): IssueTracker {
    this.adapters.set(project.id, { kind: project.kind, adapter });
    return adapter;
  }
}
