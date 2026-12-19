import {
  Bot,
  ChartColumnBig,
  FolderPlus,
  Inbox,
  ListChecks,
  PanelLeftClose,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Send,
  X,
} from "lucide-react";
import { Hotkey, SectionLabel } from "@/components/common/bits";
import { StatusDot } from "@/components/common/status-dot";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { splitPinned } from "@/lib/project-order";
import { useSnapshot } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";
import { Logo } from "../logo";
import { NavRow, rowBase } from "./nav-row";
import { NewSessionAction } from "./new-session-action";
import { SortableProjectGroup } from "./project-list";
import { SidebarFooter } from "./sidebar-footer";

/** Sessions appear under their project. The Inbox collects decisions across projects. */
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
        <Logo className="size-[22px]" />
        <span className="text-base font-semibold tracking-tight">CodeDen</span>
        {onClose ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground"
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
                className="ml-auto text-muted-foreground"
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

      <div className="space-y-2 px-3 pb-2">
        <NewSessionAction />
        <button
          type="button"
          onClick={() => openPalette(true)}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-background/40 px-2.5 text-[13px] text-muted-foreground shadow-xs transition-colors hover:border-input hover:text-foreground pointer-coarse:h-11"
        >
          <Search className="size-3.5" />
          <span>{t("nav.search")}</span>
          <Hotkey keys="Ctrl K" className="ml-auto" />
        </button>
      </div>

      <nav className="flex flex-col gap-px px-3">
        <NavRow href="/" link={{ to: "/" }}>
          <span className="flex size-4 items-center justify-center rounded-[5px] bg-primary/15 text-primary">
            <Bot className="size-3" />
          </span>
          <span className="flex-1 font-medium">{t("nav.orchestrator")}</span>
          {orchestrator && <StatusDot status={orchestrator.status} />}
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
                "flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-3xs font-semibold tabular-nums",
                urgent
                  ? "bg-status-waiting/15 text-status-waiting"
                  : "bg-sidebar-accent text-sidebar-foreground",
              )}
            >
              {inbox.length}
            </span>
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
      </nav>

      {/*
        The scroll area wraps its content in a `display: table` box that grows to the widest
        row, which stops `truncate` from ever applying. A block box keeps rows at the sidebar's
        width, so titles end in an ellipsis and trailing details stay visible.
      */}
      <ScrollArea
        data-testid="sidebar-projects"
        className="mt-3 min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!"
      >
        <div className="flex min-w-0 flex-col gap-1 px-3 pb-3">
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
            <section aria-label={t("nav.pinnedProjects")} className="flex flex-col gap-1">
              <div className="flex h-7 items-center gap-1.5 pt-1 pl-2">
                <Pin className="size-3 text-muted-foreground/70" />
                <SectionLabel>{t("nav.pinned")}</SectionLabel>
              </div>
              <SortableProjectGroup
                projects={pinned}
                sessions={data?.sessions ?? []}
                label={t("nav.pinned")}
              />
            </section>
          )}
          <section aria-label={t("nav.projects")} className="flex flex-col gap-1">
            <div className={cn("flex h-7 items-center pl-2", pinned.length > 0 && "mt-2")}>
              <SectionLabel>{t("nav.projects")}</SectionLabel>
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
