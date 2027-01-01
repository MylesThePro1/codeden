/** Where a project's issues and pull requests live, as the factory panel reports it. */
export function trackerKindOf(project: {
  kind: string;
  azureDevOps?: unknown;
}): "github" | "local" | "azure" {
  if (project.kind === "github") return "github";
  if (project.kind === "local" && project.azureDevOps) return "azure";
  return "local";
}
