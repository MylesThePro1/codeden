import { Blocks, ChartColumnBig, Settings } from "lucide-react";
import { StatusDot } from "@/components/common/status-dot";
import { isMockMode } from "@/lib/api";
import { useCliUpdates } from "@/lib/cli-updates";
import { useT } from "@/lib/i18n";
import { runnerStatusText } from "@/lib/runner-status";
import { useConnectionStore } from "@/stores/connection";
import { NavRow } from "./nav-row";

<<<<<<< HEAD
function IconButton({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Use the same enabled providers and sign-in checks as the picker. */
function ProviderStatus({ count }: { count: number }) {
  const t = useT();
  const { data } = useSetupStatus({ staleTime: 60_000 });
  const disabled = useSnapshotData((s) => s.settings.providers.disabled, []);
  const runner = useConnectionStore((s) => s.runner);
  const socket = useConnectionStore((s) => s.socket);
  const enabled = (runner?.providers ?? []).filter((p) => !disabled.includes(p.id));
  const ready = enabled.filter((p) => providerAvailability(p.id, data?.checks).ready);
  // Name what is actually missing: a realtime socket still connecting (or reconnecting after
  // a drop), or the runner, rather than calling the providers "Offline" for either.
  const summary =
    socket === "closed"
      ? t("shell.reconnecting")
      : socket !== "open"
        ? t("shell.connecting")
        : runner?.state === "draining"
          ? t("shell.runnerDraining")
          : runner && runner.state !== "connected"
            ? t("shell.runnerState", { state: runner.state })
            : data
              ? t("shell.providersReady", { ready: ready.length, enabled: enabled.length })
              : t("shell.providersEnabled", { enabled: enabled.length });
  return (
    <Link
      to="/settings/$section"
      params={{ section: "providers" }}
      className="mx-3 flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium hover:bg-sidebar-accent pointer-coarse:min-h-11"
    >
      <Blocks className="size-4 text-muted-foreground" /> {t("shell.providers")}
      <span className="ml-auto text-xs text-muted-foreground">{summary}</span>
      {count > 0 && (
        <span className="ml-auto text-xs text-status-waiting">
          {t(count === 1 ? "shell.update" : "shell.updates", { count })}
        </span>
      )}
    </Link>
  );
}

/** Quick actions and connection problems. `compact` renders a vertical stack for the rail. */
export function SidebarFooter({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const { count } = useCliUpdates();
||||||| edf40d528
function IconButton({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Use the same enabled providers and sign-in checks as the picker. */
function ProviderStatus({ count }: { count: number }) {
  const { data } = useSetupStatus({ staleTime: 60_000 });
  const disabled = useSnapshotData((s) => s.settings.providers.disabled, []);
  const runner = useConnectionStore((s) => s.runner);
  const connected = useConnectionStore((s) => s.socket === "open") && runner?.state === "connected";
  const enabled = (runner?.providers ?? []).filter((p) => !disabled.includes(p.id));
  const ready = enabled.filter((p) => providerAvailability(p.id, data?.checks).ready);
  const summary = !connected
    ? "Offline"
    : data
      ? `${ready.length}/${enabled.length} ready`
      : `${enabled.length} enabled`;
  return (
    <Link
      to="/settings/$section"
      params={{ section: "providers" }}
      className="mx-3 flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium hover:bg-sidebar-accent pointer-coarse:min-h-11"
    >
      <Blocks className="size-4 text-muted-foreground" /> Providers
      <span className="ml-auto text-xs text-muted-foreground">{summary}</span>
      {count > 0 && (
        <span className="ml-auto text-xs text-status-waiting">
          {count} update{count === 1 ? "" : "s"}
        </span>
      )}
    </Link>
  );
}

/** Quick actions and connection problems. `compact` renders a vertical stack for the rail. */
export function SidebarFooter({ compact = false }: { compact?: boolean }) {
  const { count } = useCliUpdates();
=======
/** Problems with the connection to the server or the runner; nothing while all is well. */
export function ConnectionStatus({ compact = false }: { compact?: boolean }) {
>>>>>>> upstream/main
  const runner = useConnectionStore((s) => s.runner);
  const socket = useConnectionStore((s) => s.socket);
  const status = runnerStatusText(socket, runner);
  if (!status) return null;
  return (
    <div
      role="status"
      title={status.detail}
      className="flex min-h-8 min-w-0 items-center gap-2.5 px-2.5 text-xs text-muted-foreground"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <StatusDot tone={status.tone} />
      </span>
      <span className={compact ? "sr-only" : "truncate"}>{status.label}</span>
    </div>
  );
}

/** The places that aren't about one project: what agents can do, what they cost, and settings. */
export function SidebarFooter() {
  const { count } = useCliUpdates();
  return (
    <div className="flex flex-col gap-px border-t border-sidebar-border px-3 py-2">
      <ConnectionStatus />
      <NavRow href="/agents" link={{ to: "/agents" }}>
        <Blocks className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Skills and tools</span>
      </NavRow>
      <NavRow href="/reports" link={{ to: "/reports" }}>
        <ChartColumnBig className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Usage</span>
      </NavRow>
      <NavRow
        href="/settings"
        link={{
          to: "/settings/$section",
          params: { section: count > 0 ? "providers" : "general" },
        }}
        exact={false}
      >
        <Settings className="size-4 text-muted-foreground" />
        <span className="flex-1 truncate">Settings</span>
        {count > 0 && (
          <span className="shrink-0 text-xs text-status-waiting">
            {count} update{count === 1 ? "" : "s"}
          </span>
        )}
<<<<<<< HEAD
        <IconButton label={t("shell.keyboardShortcuts")} onClick={() => openShortcuts(true)}>
          <Keyboard />
        </IconButton>
        <IconButton
          label={dark ? t("shell.lightTheme") : t("shell.darkTheme")}
          onClick={toggleTheme}
        >
          {dark ? <Sun /> : <Moon />}
        </IconButton>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t("shell.agentConfig")}
              asChild
            >
              <Link to="/agents">
                <SlidersHorizontal />
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("shell.agentConfig")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={count ? t("shell.settingsUpdates", { count }) : t("shell.settings")}
              asChild
            >
              <Link to="/settings/$section" params={{ section: "general" }} className="relative">
                <Settings />
                {count > 0 && (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
                  />
                )}
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {count ? t("shell.settingsUpdatesHint") : t("shell.settings")}
          </TooltipContent>
        </Tooltip>
      </div>
    </>
||||||| edf40d528
        <IconButton label="Keyboard shortcuts" onClick={() => openShortcuts(true)}>
          <Keyboard />
        </IconButton>
        <IconButton label={dark ? "Light theme" : "Dark theme"} onClick={toggleTheme}>
          {dark ? <Sun /> : <Moon />}
        </IconButton>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="Agent configuration"
              asChild
            >
              <Link to="/agents">
                <SlidersHorizontal />
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Agent configuration</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={
                count
                  ? `Settings · ${count} CLI update${count === 1 ? "" : "s"} available`
                  : "Settings"
              }
              asChild
            >
              <Link to="/settings/$section" params={{ section: "general" }} className="relative">
                <Settings />
                {count > 0 && (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
                  />
                )}
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {count ? "Settings · CLI updates in Providers" : "Settings"}
          </TooltipContent>
        </Tooltip>
      </div>
    </>
=======
        {isMockMode && <span className="shrink-0 text-xs text-muted-foreground">Mock</span>}
      </NavRow>
    </div>
>>>>>>> upstream/main
  );
}
