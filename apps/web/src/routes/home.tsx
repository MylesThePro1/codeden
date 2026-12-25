import { useInvitation } from "@/components/den/welcome/use-invitation";
import { CatchUp } from "@/components/home/catch-up";
import { DenInvitation } from "@/components/on-demand";
import { ProjectPicker } from "@/components/project/project-picker";
import { StartSession } from "@/components/project/start-session";
import { MobileNavButton } from "@/components/shell/mobile-nav";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useHomeProject } from "@/lib/active-project";
import { type MessageKey, useT } from "@/lib/i18n";
import { moveNewSessionDraft } from "@/lib/move-draft";
import { useSnapshot } from "@/lib/queries";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";
import { FolderPlus } from "lucide-react";
import { useUiStore } from "@/stores/ui";

<<<<<<< HEAD
const SUGGESTIONS: { icon: typeof Bot; key: MessageKey }[] = [
  { icon: Sparkles, key: "home.suggestion.projects" },
  { icon: ListChecks, key: "home.suggestion.triage" },
  { icon: ShieldAlert, key: "home.suggestion.security" },
  { icon: GitPullRequest, key: "home.suggestion.prs" },
];

/** Suggestions that fill the composer; shared by the orchestrator and PM empty states. */
export function SuggestionGrid({
  draftKey,
  items,
}: {
  draftKey: string;
  items: { icon: typeof Bot; text: string }[];
}) {
  const setText = useComposerStore((s) => s.setText);
  const focus = useComposerStore((s) => s.focus);
||||||| edf40d528
const suggestions = [
  { icon: Sparkles, text: "What's going on across my projects?" },
  { icon: ListChecks, text: "Triage the open issues in my main project" },
  { icon: ShieldAlert, text: "Run a security audit across all projects" },
  { icon: GitPullRequest, text: "Which pull requests are waiting on me?" },
];

/** Suggestions that fill the composer; shared by the orchestrator and PM empty states. */
export function SuggestionGrid({
  draftKey,
  items,
}: {
  draftKey: string;
  items: { icon: typeof Bot; text: string }[];
}) {
  const setText = useComposerStore((s) => s.setText);
  const focus = useComposerStore((s) => s.focus);
=======
/** No projects yet: the one thing to do, and what happens after it. */
function FirstProject() {
>>>>>>> upstream/main
  return (
<<<<<<< HEAD
    <div className="relative mt-8 grid w-full max-w-2xl grid-cols-2 gap-2">
      {items.map((s) => (
        <button
          key={s.text}
          type="button"
          onClick={() => {
            setText(draftKey, s.text);
            focus();
          }}
          className="flex items-center gap-3 rounded-xl border border-border bg-card/60 px-3.5 py-3 text-left text-[13px] text-muted-foreground transition-colors hover:border-primary/30 hover:bg-card hover:text-foreground"
        >
          <s.icon className="size-4 shrink-0 text-primary/80" />
          {s.text}
        </button>
      ))}
    </div>
  );
}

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

function OrchestratorEmpty({ draftKey }: { draftKey: string }) {
  const t = useT();
  const suggestions = SUGGESTIONS.map((s) => ({ icon: s.icon, text: t(s.key) }));
  return (
    <div className="relative flex flex-1 flex-col items-center justify-center px-6 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,var(--glow),transparent)]"
      />
      <div className="relative mb-5 flex size-12 items-center justify-center rounded-2xl border border-border bg-card shadow-sm">
        <Bot className="size-6 text-primary" />
      </div>
      <h2 className="relative text-2xl font-semibold tracking-tight">{t("home.title")}</h2>
      <p className="relative mt-2 max-w-md text-center text-sm text-muted-foreground">
        {t("home.intro")}
||||||| edf40d528
    <div className="relative mt-8 grid w-full max-w-2xl grid-cols-2 gap-2">
      {items.map((s) => (
        <button
          key={s.text}
          type="button"
          onClick={() => {
            setText(draftKey, s.text);
            focus();
          }}
          className="flex items-center gap-3 rounded-xl border border-border bg-card/60 px-3.5 py-3 text-left text-[13px] text-muted-foreground transition-colors hover:border-primary/30 hover:bg-card hover:text-foreground"
        >
          <s.icon className="size-4 shrink-0 text-primary/80" />
          {s.text}
        </button>
      ))}
    </div>
  );
}

function ProjectsStrip() {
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
        <FolderPlus className="size-3.5" /> Add project
      </button>
    </div>
  );
}

function OrchestratorEmpty({ draftKey }: { draftKey: string }) {
  return (
    <div className="relative flex flex-1 flex-col items-center justify-center px-6 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,var(--glow),transparent)]"
      />
      <div className="relative mb-5 flex size-12 items-center justify-center rounded-2xl border border-border bg-card shadow-sm">
        <Bot className="size-6 text-primary" />
      </div>
      <h2 className="relative text-2xl font-semibold tracking-tight">What should we build?</h2>
      <p className="relative mt-2 max-w-md text-center text-sm text-muted-foreground">
        Talk to the orchestrator. It knows what's running in every project, hands work to project
        managers and keeps every step visible in GitHub.
=======
    <div className="mx-auto my-auto flex max-w-md flex-col items-center px-6 pb-[12vh] text-center">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
        Add your first project
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        A project is a folder with your code, or a repository to clone from GitHub. Once it's here,
        describe a task and an agent starts on it in its own copy.
>>>>>>> upstream/main
      </p>
      <Button
        size="lg"
        className="mt-5 px-4"
        onClick={() => useUiStore.getState().setAddProjectOpen(true)}
      >
        <FolderPlus /> Add a project
      </Button>
    </div>
  );
}

/** Home (§13): start something, or see where everything stands. */
export function HomePage() {
  const loaded = useSnapshot().data !== undefined;
  const project = useHomeProject();
  const setProject = useLayoutStore((s) => s.setHomeProject);
  const { drawerNav } = useViewport();
  const invitation = useInvitation(project?.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="home">
      {drawerNav && (
        <div className="flex h-[var(--page-bar)] shrink-0 items-center px-4">
          <MobileNavButton />
        </div>
      )}
      <div className="workspace-enter flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
        {!loaded ? (
          <Skeleton className="mx-auto mt-[16vh] h-40 w-4/5 max-w-xl rounded-2xl" />
        ) : !project ? (
          <FirstProject />
        ) : (
          <div className="flex shrink-0 flex-col pt-4 pb-16 md:pt-[11vh]">
            <div className="mb-5 flex flex-col items-center gap-1.5 px-4 text-center">
              <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
                What should we work on?
              </h1>
              <p className="flex max-w-full items-center gap-0.5 text-[15px] text-muted-foreground">
                in
                <ProjectPicker
                  project={project}
                  onPick={(id) => {
                    moveNewSessionDraft(project.id, id);
                    setProject(id);
                  }}
                />
              </p>
            </div>
            <StartSession key={project.id} project={project} />
            {invitation.shown && (
              <div className="mt-10">
                <DenInvitation onAnswered={invitation.answered} onDismiss={invitation.dismiss} />
              </div>
            )}
            <div className="mt-10">
              <CatchUp />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
