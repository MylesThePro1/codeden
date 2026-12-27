import { Role, Timestamp, ToolKind, TranscriptSearchKind } from "@codeden/contracts";
import {
  type AsyncRouteComponent,
  createRootRoute,
  createRoute,
  createRouter,
  ErrorComponent,
  type ErrorComponentProps,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PanelLoading, ReloadPrompt } from "@/components/common/lazy-component";
import { FactoryGuideSheet } from "@/components/factory/factory-guide";
import type { FactoryPanelView } from "@/components/factory/factory-panel";
import { AppShell } from "@/components/shell/app-shell";
import { AppToaster } from "@/components/shell/app-toaster";
import { SignInScreen } from "@/components/shell/sign-in";
import { UnauthorizedScreen } from "@/components/shell/unauthorized";
import { isChunkLoadError } from "@/lib/chunk-error";
import { opensDen } from "@/lib/home-view";
import { lazyPage } from "@/lib/load-part";
import { useInPageWindow } from "@/lib/page-window";
import { AGENT_TABS, type AgentTab } from "@/routes/agent-tabs";
import type { AutomationsTab } from "@/routes/automations";
import type { ProjectTab } from "@/routes/project";
import { useConnectionStore } from "@/stores/connection";

/*
 * Every page loads from its own chunk, so the first load downloads only the shell and the page
 * it opens; heavy libraries go further, behind `@/components/on-demand` (see apps/web/README.md).
 * A chunk that fails to load after an update reloads the app once, then shows a reload prompt.
 * While the server is gone it says so, and the next visit tries again (`lazyPage`).
 */
const AgentsPage = lazyPage(() => import("@/routes/agents"), "AgentsPage");
const AutomationPage = lazyPage(() => import("@/routes/automation"), "AutomationPage");
const NewAutomationPage = lazyPage(() => import("@/routes/automation-new"), "NewAutomationPage");
const AutomationsPage = lazyPage(() => import("@/routes/automations"), "AutomationsPage");
const FactoryItemPage = lazyPage(() => import("@/routes/factory-item"), "FactoryItemPage");
const FactoryViewPage = lazyPage(() => import("@/routes/factory-view"), "FactoryViewPage");
const ControlPage = lazyPage(() => import("@/routes/control"), "ControlPage");
const WorkQueuePage = lazyPage(() => import("@/routes/work-queue"), "WorkQueuePage");
const DenPage = lazyPage(() => import("@/routes/den"), "DenPage");
const HomePage = lazyPage(() => import("@/routes/home"), "HomePage");
const InboxPage = lazyPage(() => import("@/routes/inbox"), "InboxPage");
const MemoryPage = lazyPage(() => import("@/routes/memory"), "MemoryPage");
const OrchestratorPage = lazyPage(() => import("@/routes/orchestrator"), "OrchestratorPage");
const NewSessionPage = lazyPage(() => import("@/routes/new-session"), "NewSessionPage");
const PmPage = lazyPage(() => import("@/routes/pm"), "PmPage");
const ProjectPage = lazyPage(() => import("@/routes/project"), "ProjectPage");
const ReportsPage = lazyPage(() => import("@/routes/reports"), "ReportsPage");
const SearchPage = lazyPage(() => import("@/routes/search"), "SearchPage");
const SessionPage = lazyPage(() => import("@/routes/session"), "SessionPage");
const SettingsPage = lazyPage(() => import("@/routes/settings"), "SettingsPage");
const SetupPage = lazyPage(() => import("@/routes/setup"), "SetupPage");
const VisionPage = lazyPage(() => import("@/routes/vision"), "VisionPage");
/** Where the Den's worlds are built, against a scripted factory. Not in production builds. */
const DenDevPage = import.meta.env.DEV
  ? lazyPage(() => import("@/routes/den-dev"), "DenDevPage")
  : () => null;

/**
 * A route component that renders the lazy `page` with the route's params. Passing on the page's
 * `preload` lets the router fetch its chunk before it shows the route (the current page stays up
 * meanwhile) and when a link to it is hovered or focused (`defaultPreload: "intent"`).
 */
function withPage(
  page: Pick<AsyncRouteComponent<never>, "preload">,
  component: () => ReactNode,
): AsyncRouteComponent<object> {
  return Object.assign(component, { preload: async () => page.preload?.() });
}

/** A page that failed to render; a chunk that couldn't be fetched offers a reload. */
function RouteError({ error }: ErrorComponentProps) {
  return isChunkLoadError(error) ? <ReloadPrompt /> : <ErrorComponent error={error} />;
}

function Root() {
  const auth = useConnectionStore((s) => s.auth);
  const isInWindow = useInPageWindow();
  if (auth === "unauthorized") return <UnauthorizedScreen />;
  if (auth === "signin") return <SignInScreen />;
  // Around the Den's window there is a root already, with its notices.
  if (isInWindow) return <Outlet />;
  return (
    <>
      <Outlet />
      <AppToaster />
      <FactoryGuideSheet />
    </>
  );
}

const rootRoute = createRootRoute({ component: Root });

const shell = createRoute({ getParentRoute: () => rootRoute, id: "shell", component: AppShell });

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

const sessionRoute = createRoute({
  getParentRoute: () => shell,
  path: "/sessions/$sessionId",
  // A transcript search hit: `?item=` opens the transcript at this item; `thread` and
  // `threadItem` also open a subagent's thread beside it at that item.
  validateSearch: (
    s: Record<string, unknown>,
  ): { item?: string; thread?: string; threadItem?: string } => {
    const [item, thread, threadItem] = [text(s.item), text(s.thread), text(s.threadItem)];
    return {
      ...(item ? { item } : {}),
      ...(thread && threadItem ? { thread, threadItem } : {}),
    };
  },
  component: withPage(SessionPage, function Session() {
    const { sessionId } = sessionRoute.useParams();
    const { item, thread, threadItem } = sessionRoute.useSearch();
    return (
      <SessionPage
        sessionId={sessionId}
        focusItemId={item}
        focusThread={thread && threadItem ? { threadId: thread, itemId: threadItem } : undefined}
      />
    );
  }),
});

/** A comma-separated search parameter kept to the values in `allowed`, in `allowed` order. */
function listParam(value: unknown, allowed: readonly string[]): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const picked = allowed.filter((a) =>
    raw
      .split(",")
      .map((s) => s.trim())
      .includes(a),
  );
  return picked.length > 0 ? picked.join(",") : undefined;
}

const searchRoute = createRoute({
  getParentRoute: () => shell,
  path: "/search",
  // `archived=false` leaves out archived sessions (they are included by default).
  // `kinds`/`toolKinds` are comma-separated; `from`/`to` are ISO timestamps.
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    q?: string;
    project?: string;
    role?: Role;
    kinds?: string;
    toolKinds?: string;
    from?: string;
    to?: string;
    archived?: false;
  } => {
    const role = Role.safeParse(s.role);
    const kinds = listParam(s.kinds, TranscriptSearchKind.options);
    const toolKinds = listParam(s.toolKinds, ToolKind.options);
    const from = Timestamp.safeParse(s.from);
    const to = Timestamp.safeParse(s.to);
    return {
      ...(text(s.q) ? { q: text(s.q) } : {}),
      ...(text(s.project) ? { project: text(s.project) } : {}),
      ...(role.success ? { role: role.data } : {}),
      ...(kinds ? { kinds } : {}),
      ...(toolKinds ? { toolKinds } : {}),
      ...(from.success ? { from: from.data } : {}),
      ...(to.success ? { to: to.data } : {}),
      ...(s.archived === false || s.archived === "false" ? { archived: false as const } : {}),
    };
  },
  component: withPage(SearchPage, function Search() {
    const { q, project, role, kinds, toolKinds, from, to, archived } = searchRoute.useSearch();
    return (
      <SearchPage
        q={q ?? ""}
        filters={{
          projectId: project,
          role,
          kinds: kinds?.split(",") as TranscriptSearchKind[] | undefined,
          toolKinds: toolKinds?.split(",") as ToolKind[] | undefined,
          from,
          to,
          includeArchived: archived !== false,
        }}
      />
    );
  }),
});

const PROJECT_TABS: ProjectTab[] = ["factory", "sessions", "github", "tech-debt", "settings"];
const FACTORY_VIEWS: FactoryPanelView[] = ["now", "prs", "results"];
const projectRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId",
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    newSession?: boolean;
    tab?: ProjectTab;
    archived?: boolean;
    view?: FactoryPanelView;
    work?: number;
  } => ({
    ...(s.newSession ? { newSession: true } : {}),
    ...(PROJECT_TABS.includes(s.tab as ProjectTab) ? { tab: s.tab as ProjectTab } : {}),
    // The Sessions tab shows the archived ones.
    ...(s.archived ? { archived: true } : {}),
    // Which of the Factory tab's views is open.
    ...(FACTORY_VIEWS.includes(s.view as FactoryPanelView)
      ? { view: s.view as FactoryPanelView }
      : {}),
    // The work item or change that is open, in a project that keeps them here.
    ...(Number(s.work) > 0 ? { work: Number(s.work) } : {}),
  }),
  // `?newSession=true` opened the old New session dialog; links to it open the draft now.
  beforeLoad: ({ search, params }) => {
    if (search.newSession) {
      throw redirect({ to: "/projects/$projectId/new", params, replace: true });
    }
  },
  component: withPage(ProjectPage, function Project() {
    const { projectId } = projectRoute.useParams();
    const { tab, archived, view, work } = projectRoute.useSearch();
    return (
      <ProjectPage
        key={projectId}
        projectId={projectId}
        tab={tab}
        factoryView={view}
        work={work}
        sessionView={archived ? "archived" : "active"}
      />
    );
  }),
});

const newSessionRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/new",
  component: withPage(NewSessionPage, function NewSession() {
    const { projectId } = newSessionRoute.useParams();
    return <NewSessionPage key={projectId} projectId={projectId} />;
  }),
});

const pmRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/pm",
  component: withPage(PmPage, function Pm() {
    const { projectId } = pmRoute.useParams();
    return <PmPage key={projectId} projectId={projectId} />;
  }),
});

const AUTOMATION_TABS: AutomationsTab[] = ["automations", "runs", "templates"];
const automationsRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/automations",
  validateSearch: (s: Record<string, unknown>): { tab?: AutomationsTab } =>
    AUTOMATION_TABS.includes(s.tab as AutomationsTab) && s.tab !== "automations"
      ? { tab: s.tab as AutomationsTab }
      : {},
  component: withPage(AutomationsPage, function Automations() {
    const { projectId } = automationsRoute.useParams();
    const { tab } = automationsRoute.useSearch();
    return <AutomationsPage key={projectId} projectId={projectId} tab={tab ?? "automations"} />;
  }),
});

const newAutomationRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/automations/new",
  // Prefilled from a template (`?template=`) or from a session (`?session=`, "Make an automation…").
  validateSearch: (s: Record<string, unknown>): { template?: string; session?: string } => ({
    ...(typeof s.template === "string" && s.template ? { template: s.template } : {}),
    ...(typeof s.session === "string" && s.session ? { session: s.session } : {}),
  }),
  component: withPage(NewAutomationPage, function NewAutomation() {
    const { projectId } = newAutomationRoute.useParams();
    const { template, session } = newAutomationRoute.useSearch();
    return (
      <NewAutomationPage
        key={`${projectId}:${template ?? ""}:${session ?? ""}`}
        projectId={projectId}
        templateId={session ? undefined : template}
        sessionId={session}
      />
    );
  }),
});

const automationRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/automations/$automationId",
  component: withPage(AutomationPage, function AutomationDetail() {
    const { projectId, automationId } = automationRoute.useParams();
    return <AutomationPage key={automationId} projectId={projectId} automationId={automationId} />;
  }),
});

const factoryItemRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/factory/$itemId",
  component: withPage(FactoryItemPage, function FactoryItemDetail() {
    const { projectId, itemId } = factoryItemRoute.useParams();
    return <FactoryItemPage key={itemId} projectId={projectId} itemId={itemId} />;
  }),
});

/**
 * The Factory view: full screen, outside the app shell (no sidebar or side panels), so it can be
 * kept open on a second screen. Its static `view` segment ranks above `factory/$itemId`.
 */
const factoryViewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId/factory/view",
  component: withPage(FactoryViewPage, function FactoryView() {
    const { projectId } = factoryViewRoute.useParams();
    return <FactoryViewPage key={projectId} projectId={projectId} />;
  }),
});

const visionRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/vision",
  component: withPage(VisionPage, function Vision() {
    const { projectId } = visionRoute.useParams();
    return <VisionPage projectId={projectId} />;
  }),
});

/** `?file=` names the open memory file (`memoryKey`). */
const memorySearch = (s: Record<string, unknown>): { file?: string } =>
  typeof s.file === "string" ? { file: s.file } : {};

const projectMemoryRoute = createRoute({
  getParentRoute: () => shell,
  path: "/projects/$projectId/memory",
  validateSearch: memorySearch,
  component: withPage(MemoryPage, function ProjectMemory() {
    const { projectId } = projectMemoryRoute.useParams();
    const { file } = projectMemoryRoute.useSearch();
    return <MemoryPage key={projectId} projectId={projectId} file={file} />;
  }),
});

/** The global memory files, for when there is no project to show them with. */
const memoryRoute = createRoute({
  getParentRoute: () => shell,
  path: "/memory",
  validateSearch: memorySearch,
  component: withPage(MemoryPage, function GlobalMemory() {
    const { file } = memoryRoute.useSearch();
    return <MemoryPage projectId={null} file={file} />;
  }),
});

const settingsSectionRoute = createRoute({
  getParentRoute: () => shell,
  path: "/settings/$section",
  component: withPage(SettingsPage, function Settings() {
    const { section } = settingsSectionRoute.useParams();
    return <SettingsPage section={section} />;
  }),
});

const agentsRoute = createRoute({
  getParentRoute: () => shell,
  path: "/agents",
  // `memory` is the old Memory tab's value: memory has its own page per project now, and
  // old links (bookmarks, the desktop app's history) land there.
  validateSearch: (
    s: Record<string, unknown>,
  ): { tab?: AgentTab | "memory"; project?: string } => ({
    tab:
      s.tab === "memory" || AGENT_TABS.some((t) => t.id === s.tab)
        ? (s.tab as AgentTab | "memory")
        : undefined,
    project: typeof s.project === "string" ? s.project : undefined,
  }),
  beforeLoad: ({ search }) => {
    if (search.tab !== "memory") return;
    throw search.project && search.project !== "global"
      ? redirect({
          to: "/projects/$projectId/memory",
          params: { projectId: search.project },
          replace: true,
        })
      : redirect({ to: "/memory", replace: true });
  },
  component: withPage(AgentsPage, function Agents() {
    const { tab, project } = agentsRoute.useSearch();
    return (
      <AgentsPage tab={!tab || tab === "memory" ? "skills" : tab} projectId={project ?? null} />
    );
  }),
});

const inboxRoute = createRoute({
  getParentRoute: () => shell,
  path: "/inbox",
  // `?item=` scrolls that item into view (a toast's Open).
  validateSearch: (s: Record<string, unknown>): { item?: string } =>
    typeof s.item === "string" && s.item ? { item: s.item } : {},
  component: withPage(InboxPage, function Inbox() {
    const { item } = inboxRoute.useSearch();
    return <InboxPage focusItemId={item} />;
  }),
});

const workQueueRoute = createRoute({
  getParentRoute: () => shell,
  path: "/work-queue",
  component: withPage(WorkQueuePage, function WorkQueue() {
    return <WorkQueuePage />;
  }),
});

const reportsRoute = createRoute({
  getParentRoute: () => shell,
  path: "/reports",
  validateSearch: (s: Record<string, unknown>): { project?: string } =>
    typeof s.project === "string" ? { project: s.project } : {},
  component: withPage(ReportsPage, function Reports() {
    const { project } = reportsRoute.useSearch();
    return <ReportsPage key={project ?? "all"} projectId={project} />;
  }),
});

/**
 * The Den (§13): every factory project at once, full screen and outside the app shell, around the
 * orchestrator's chat.
 */
const denRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/den",
  component: DenPage,
});

const denDevRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/den/dev",
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw redirect({ to: "/", replace: true });
  },
  component: DenDevPage,
});

const routeTree = rootRoute.addChildren([
  shell.addChildren([
    createRoute({
      getParentRoute: () => shell,
      path: "/",
      // Opening CodeDen goes straight to the Den for whoever chose it as their home view.
      beforeLoad: () => {
        if (opensDen()) throw redirect({ to: "/den", replace: true });
      },
      component: HomePage,
    }),
    createRoute({
      getParentRoute: () => shell,
      path: "/orchestrator",
      component: OrchestratorPage,
    }),
    createRoute({ getParentRoute: () => shell, path: "/control", component: ControlPage }),
    inboxRoute,
    workQueueRoute,
    reportsRoute,
    searchRoute,
    sessionRoute,
    projectRoute,
    newSessionRoute,
    pmRoute,
    automationsRoute,
    newAutomationRoute,
    automationRoute,
    factoryItemRoute,
    visionRoute,
    projectMemoryRoute,
    memoryRoute,
    createRoute({
      getParentRoute: () => shell,
      path: "/settings",
      beforeLoad: () => {
        throw redirect({ to: "/settings/$section", params: { section: "general" } });
      },
    }),
    settingsSectionRoute,
    agentsRoute,
  ]),
  createRoute({ getParentRoute: () => rootRoute, path: "/setup", component: SetupPage }),
  factoryViewRoute,
  denRoute,
  denDevRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  // A page whose chunk isn't there yet shows a spinner meanwhile.
  defaultPendingComponent: PanelLoading,
  // Say so soon, and never hold a page back once it is there.
  defaultPendingMs: 200,
  defaultPendingMinMs: 0,
  defaultErrorComponent: RouteError,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
