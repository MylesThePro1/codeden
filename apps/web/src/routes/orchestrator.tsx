import { Link } from "@tanstack/react-router";
import { Bot, FolderPlus, GitPullRequest, ListChecks, ShieldAlert, Sparkles } from "lucide-react";
import { RoleChat } from "@/components/orchestration/role-chat";
import { SuggestionGrid } from "@/components/orchestration/suggestion-grid";
import { ProjectTile } from "@/components/shell/sidebar/project-group";
import { useT } from "@/lib/i18n";
import { useSnapshotData } from "@/lib/queries";
import { useUiStore } from "@/stores/ui";

function ProjectsStrip() {
  const t = useT();
  const projects = useSnapshotData((s) => s.projects, []);
  const setAddProject = useUiStore((s) => s.setAddProjectOpen);
  return (
    <div className="relative mt-6 flex max-w-2xl flex-wrap items-center justify-center gap-1.5">
      {projects.map((p) => (
        <Link
          key={p.id}
          to="/projects/$projectId"
          params={{ projectId: p.id }}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card/60 px-2.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ProjectTile project={p} /> {p.name}
        </Link>
      ))}
      <button
        type="button"
        onClick={() => setAddProject(true)}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-border px-2.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <FolderPlus className="size-3.5" /> {t("nav.addProject")}
      </button>
    </div>
  );
}

/** The orchestrator chat (§8.1): one conversation about everything, across projects. */
export function OrchestratorPage() {
  const t = useT();
  const suggestions = [
    { icon: Sparkles, text: t("home.suggestion.projects") },
    { icon: ListChecks, text: t("home.suggestion.triage") },
    { icon: ShieldAlert, text: t("home.suggestion.security") },
    { icon: GitPullRequest, text: t("home.suggestion.prs") },
  ];
  return (
    <RoleChat
      kind="orchestrator"
      projectId={null}
      empty={(draftKey) => (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <Bot className="mb-4 size-8 text-primary" aria-hidden />
          <h2 className="text-2xl font-semibold tracking-tight">One chat for every project</h2>
          <p className="mt-2 max-w-md text-center text-sm leading-relaxed text-muted-foreground">
            The orchestrator knows what's running everywhere. Ask it for an overview, or tell it
            what you want done: it hands the work to the right project manager.
          </p>
          <SuggestionGrid draftKey={draftKey} items={suggestions} />
          <ProjectsStrip />
        </div>
      )}
    />
  );
}
