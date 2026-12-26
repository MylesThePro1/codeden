import {
  Bot,
  ChartColumnBig,
  FolderPlus,
  House,
  Inbox,
  ListChecks,
  PanelLeftClose,
  Plus,
  RotateCcw,
  Search,
  Send,
  X,
} from "lucide-react";
import { SectionLabel } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { splitPinned } from "@/lib/project-order";
import { useSnapshot } from "@/lib/queries";
import { formatCombo, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";
import { Logo } from "../logo";
import { PROJECTS_HEADING_ID } from "./archive-project-dialog";
import { DenButton } from "./den-button";
import { NavRow, rowBase } from "./nav-row";
import { NewSessionAction } from "./new-session-action";
import { SortableProjectGroup } from "./project-list";
import { SidebarFooter } from "./sidebar-footer";

/**
 * The way around: start a session, the places that span every project, then each project with its
 * active sessions, and what is set up once at the foot.
 */
export function Sidebar({ width, onClose }: { width: number | string; onClose?: () => void }) {
  const t = useT();
  const { data, isPending, isError, error, refetch } = useSnapshot();
  const density = useLayoutStore((s) => s.density);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const openPalette = useUiStore((s) => s.setPaletteOpen);
  const openAddProject = useUiStore((s) => s.setAddProjectOpen);

  const inbox = data?.inbox.filter((i) => i.status === "open") ?? [];
  const urgent = inbox.some((i) => i.kind === "approval" || i.kind === "question");
  const orchestrator = data?.sessions.findLast((s) => s.role === "orchestrator" && !s.archivedAt);
  const { pinned, others } = splitPinned(data?.projects ?? []);

  return (
    <aside
      style={{ width }}
      data-density={density}
      className="flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-[var(--page-bar)] shrink-0 items-center gap-2 pr-2 pl-4">
        <Logo className="size-6" />
        <span className="mr-auto text-[15px] font-semibold tracking-tight">CodeDen</span>
        <DenButton />
        {onClose ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            onClick={onClose}
            aria-label={t("nav.closeMenu")}
          >
            <X />
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                onClick={toggleSidebar}
                aria-label={t("nav.collapse")}
              >
                <PanelLeftClose />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("nav.collapseHint")}</TooltipContent>
          </Tooltip>
        )}
      </div>

      <div className="px-3 pb-2">
        <NewSessionAction />
      </div>

      <nav aria-label="Main" className="flex flex-col gap-px px-3">
        <NavRow href="/" link={{ to: "/" }}>
          <House className="size-4 text-muted-foreground" />
          <span className="flex-1">Home</span>
        </NavRow>
        <NavRow href="/control" link={{ to: "/control" }}>
          <Send className="size-4 text-muted-foreground" />
          <span className="flex-1">{t("nav.control")}</span>
        </NavRow>
        <NavRow href="/inbox" link={{ to: "/inbox" }}>
          <Inbox className="size-4 text-muted-foreground" />
          <span className="flex-1">{t("nav.inbox")}</span>
          {inbox.length > 0 && (
            <span
              className={cn(
                "text-xs tabular-nums",
                urgent ? "font-semibold text-status-waiting" : "text-muted-foreground",
              )}
            >
              {inbox.length}
            </span>
          )}
        </NavRow>
        <NavRow href="/orchestrator" link={{ to: "/orchestrator" }}>
          <Bot className="size-4 text-muted-foreground" />
          <span className="flex-1">{t("nav.orchestrator")}</span>
          {orchestrator && ["running", "waiting"].includes(orchestrator.status) && (
            <StatusDot status={orchestrator.status} />
          )}
        </NavRow>
        <NavRow href="/work-queue" link={{ to: "/work-queue" }}>
          <ListChecks className="size-4 text-muted-foreground" />
          <span className="flex-1">{t("nav.workQueue")}</span>
        </NavRow>
        <NavRow href="/reports" link={{ to: "/reports" }}>
          <ChartColumnBig className="size-4 text-muted-foreground" />
          <span className="flex-1">{t("nav.usage")}</span>
        </NavRow>
        <button type="button" onClick={() => openPalette(true)} className={rowBase}>
          <Search className="size-4 text-muted-foreground" />
          <span className="flex-1 text-left">{t("nav.searchShort")}</span>
          <span className="text-xs text-muted-foreground pointer-coarse:hidden">
            {formatCombo(shortcut("palette").combo)}
          </span>
        </button>
      </nav>

      {/*
        The scroll area wraps its content in a `display: table` box that grows to the widest
        row, which stops `truncate` from ever applying. A block box keeps rows at the sidebar's
        width, so titles end in an ellipsis and trailing details stay visible.
      */}
      <ScrollArea
        data-testid="sidebar-projects"
        className="mt-4 min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!"
      >
        <div className="flex min-w-0 flex-col gap-0.5 px-3 pb-3">
          {!data && isPending && (
            <div
              role="status"
              aria-label={t("nav.loadingSessions")}
              className="flex flex-col gap-2 px-2 py-1"
            >
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-6 animate-pulse rounded-md bg-sidebar-accent/60"
                  style={{ width: `${90 - i * 12}%` }}
                />
              ))}
            </div>
          )}
          {!data && isError && (
            <div
              role="alert"
              className="mx-1 flex flex-col items-start gap-2 rounded-md border border-sidebar-border p-3"
            >
              <p className="text-xs font-medium">{t("nav.sessionsError")}</p>
              <p className="text-2xs text-muted-foreground">{error.message}</p>
              <Button variant="outline" size="xs" onClick={() => void refetch()}>
                <RotateCcw /> {t("common.retry")}
              </Button>
            </div>
          )}
          {pinned.length > 0 && (
            <section aria-label={t("nav.pinnedProjects")} className="flex flex-col gap-0.5">
              <div className="flex h-7 items-center pl-2.5">
                <SectionLabel>{t("nav.pinned")}</SectionLabel>
              </div>
              <SortableProjectGroup
                projects={pinned}
                sessions={data?.sessions ?? []}
                label={t("nav.pinned")}
              />
            </section>
          )}
          <section aria-label={t("nav.projects")} className="flex flex-col gap-0.5">
            <div className={cn("flex h-7 items-center pr-1 pl-2.5", pinned.length > 0 && "mt-3")}>
              <h2
                id={PROJECTS_HEADING_ID}
                tabIndex={-1}
                className="rounded-sm text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                {t("nav.projects")}
              </h2>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="ml-auto text-muted-foreground"
                    aria-label={t("nav.addProject")}
                    onClick={() => openAddProject(true)}
                  >
                    <Plus />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("nav.addProjectHint")}</TooltipContent>
              </Tooltip>
            </div>
            <SortableProjectGroup
              projects={others}
              sessions={data?.sessions ?? []}
              label={t("nav.projects")}
            />
          </section>
          {data && data.projects.length === 0 && (
            <button
              type="button"
              onClick={() => openAddProject(true)}
              className={cn(rowBase, "text-muted-foreground")}
            >
              <FolderPlus className="size-4" /> {t("nav.firstProject")}
            </button>
          )}
        </div>
      </ScrollArea>

      <SidebarFooter />
    </aside>
  );
}
