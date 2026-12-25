import { Link } from "@tanstack/react-router";
import { useActiveProject } from "@/lib/active-project";
import { useT } from "@/lib/i18n";
import { SquarePen } from "lucide-react";
import { useUiStore } from "@/stores/ui";

/**
 * Starts a session in the project you're in (or were in last). The New session view names the
 * project and lets you change it, so nothing starts in the wrong place unseen.
 */
export function NewSessionAction({ rail = false }: { rail?: boolean }) {
<<<<<<< HEAD
  const t = useT();
  const { data } = useSnapshot();
  const add = () => {
    useUiStore.getState().setNavOpen(false);
    useUiStore.getState().setAddProjectOpen(true);
  };
||||||| edf40d528
  const { data } = useSnapshot();
  const add = () => {
    useUiStore.getState().setNavOpen(false);
    useUiStore.getState().setAddProjectOpen(true);
  };
=======
  const project = useActiveProject();
  const className = rail
    ? "flex size-9 items-center justify-center rounded-lg text-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-10"
    : "flex min-h-9 w-full items-center gap-2.5 rounded-lg border border-sidebar-border bg-sidebar-accent/70 px-2.5 text-[13px] font-medium text-sidebar-accent-foreground outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:min-h-11";
  const content = (
    <>
      <SquarePen className="size-4" />
      {!rail && "New session"}
    </>
  );
  if (!project) {
    return (
      <button
        type="button"
        aria-label="New session"
        title="Add a project first"
        className={className}
        onClick={() => {
          useUiStore.getState().setNavOpen(false);
          useUiStore.getState().setAddProjectOpen(true);
        }}
      >
        {content}
      </button>
    );
  }
>>>>>>> upstream/main
  return (
<<<<<<< HEAD
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("nav.newSession")}
          title={t("nav.newSession")}
          className={
            rail
              ? "flex size-9 items-center justify-center rounded-lg hover:bg-accent"
              : "flex min-h-9 w-full items-center gap-2.5 rounded-lg border bg-card px-2.5 text-sm font-medium shadow-xs transition-colors hover:border-primary/40 hover:bg-accent pointer-coarse:min-h-11"
          }
        >
          <SquarePen className="size-4" />
          {!rail && (
            <>
              {t("nav.newSession")}
              <Plus className="ml-auto size-3.5 text-muted-foreground" />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>{t("nav.chooseProject")}</DropdownMenuLabel>
        {data?.projects.map((p) => (
          <DropdownMenuItem key={p.id} asChild>
            <Link
              to="/projects/$projectId/new"
              params={{ projectId: p.id }}
              onClick={() => useUiStore.getState().setNavOpen(false)}
            >
              <ProjectTile project={p} />
              <span className="truncate">{p.name}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={add}>
          <Plus /> {t("nav.addProject")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
||||||| edf40d528
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="New session"
          title="New session"
          className={
            rail
              ? "flex size-9 items-center justify-center rounded-lg hover:bg-accent"
              : "flex min-h-9 w-full items-center gap-2.5 rounded-lg border bg-card px-2.5 text-sm font-medium shadow-xs transition-colors hover:border-primary/40 hover:bg-accent pointer-coarse:min-h-11"
          }
        >
          <SquarePen className="size-4" />
          {!rail && (
            <>
              New session
              <Plus className="ml-auto size-3.5 text-muted-foreground" />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Choose a project</DropdownMenuLabel>
        {data?.projects.map((p) => (
          <DropdownMenuItem key={p.id} asChild>
            <Link
              to="/projects/$projectId/new"
              params={{ projectId: p.id }}
              onClick={() => useUiStore.getState().setNavOpen(false)}
            >
              <ProjectTile project={p} />
              <span className="truncate">{p.name}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={add}>
          <Plus /> Add project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
=======
    <Link
      to="/projects/$projectId/new"
      params={{ projectId: project.id }}
      aria-label="New session"
      title={`New session in ${project.name}`}
      className={className}
    >
      {content}
    </Link>
>>>>>>> upstream/main
  );
}
