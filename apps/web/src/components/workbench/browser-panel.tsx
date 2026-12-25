import { type AppTestRun, type BrowserInput } from "@codeden/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/bits";
import { useSettings } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/button";
import { latestAppTestRun } from "@/lib/app-test";
import { platform } from "@/lib/platform";
import { AppTestResult } from "./browser/app-test-result";
import { BrowserCanvas } from "./browser/browser-canvas";
import { BrowserTabs } from "./browser/browser-tabs";
import { BrowserToolbar } from "./browser/browser-toolbar";
import { DevServerMenu } from "./browser/dev-servers";
import { NativeBrowserView } from "./browser/native-browser-view";
import { PageDialogLayer } from "./browser/page-dialog";
import { usePanelViewport, type ViewportMode } from "./browser/use-panel-viewport";
import { type SessionBrowser, useSessionBrowser } from "./browser/use-session-browser";

/**
 * The browser the agents drive (§12.2). In the desktop app it is a real browser view laid over
 * the panel (§17 Phase 2); elsewhere, and for a browser on the runner's Chromium, it is the
 * screencast, edge to edge. Either way the page is laid out at the panel's own size, and clicks,
 * keys and scrolling go straight to it.
 */
export function BrowserPanel({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const nativeCapable = platform.capabilities.nativeBrowser;
  const browser = useSessionBrowser(sessionId, nativeCapable);
  const native = nativeCapable && browser.engine === "native";
  const [mode, setMode] = useState<ViewportMode>("fit");
  const [appTest, setAppTest] = useState<AppTestRun | null>(null);
  const [appTestBusy, setAppTestBusy] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const recorded = useQuery({
    queryKey: ["app-tests", sessionId],
    queryFn: () => client.browser.appTests(sessionId),
  });
  const shownTest = appTest ?? latestAppTestRun(recorded.data?.runs ?? [], dismissedAt) ?? null;
  const channel = browser.channel;
  const onInput = useCallback((input: BrowserInput) => channel?.input(input), [channel]);
  // Re-registering as a viewer makes the runner send its current picture.
  const onStall = useCallback(() => channel?.watch(), [channel]);
  // A native view has the panel's size already; only the screencast reports one.
  const measure = usePanelViewport(native ? null : channel, mode, browser.viewport?.mine);
  // The desktop window starts without frames; a browser on the runner's Chromium needs them.
  const needsFrames = nativeCapable && browser.open === true && browser.engine === "runner";
  useEffect(() => {
    if (needsFrames) channel?.watch();
  }, [needsFrames, channel]);
  const { settings } = useSettings();
  const [moving, setMoving] = useState(false);
  const moveToApp = async () => {
    setMoving(true);
    await browser.moveToApp();
    setMoving(false);
  };
  const activeId = browser.activeTab?.tabId;
  const activeUrl = browser.activeTab?.url;
  const runAppTest = useCallback(async () => {
    setAppTestBusy(true);
    try {
      const { run } = await client.browser.runAppTest(sessionId, {
        ...(activeUrl && activeUrl !== "about:blank" ? { url: activeUrl } : {}),
      });
      setAppTest(run);
      void queryClient.invalidateQueries({ queryKey: ["app-tests", sessionId] });
    } catch (error) {
      toast.error("App test could not run", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setAppTestBusy(false);
    }
  }, [client, sessionId, activeUrl, queryClient]);
  const onDialogAnswer = useCallback(
    (dialogId: string, accept: boolean, text?: string) => {
      if (channel?.dialog(dialogId, accept, text)) return true;
      toast.error("Not connected to the browser", { description: "Answer again once it's back." });
      return false;
    },
    [channel],
  );

  if (browser.open === false) return <ClosedState sessionId={sessionId} browser={browser} />;
  if (browser.open === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {browser.connection === "closed"
          ? "Reconnecting to the session browser…"
          : "Connecting to the session browser…"}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" data-testid="browser-panel">
      <BrowserTabs sessionId={sessionId} browser={browser} />
      <BrowserToolbar
        sessionId={sessionId}
        browser={browser}
        native={native}
        viewportMode={mode}
        onViewportMode={setMode}
        onRunAppTest={() => void runAppTest()}
        appTestBusy={appTestBusy}
      />
<<<<<<< HEAD
      {shownTest && (
        <AppTestResult
          run={shownTest}
          onDismiss={() => {
            setDismissedAt(shownTest.startedAt);
            setAppTest(null);
          }}
        />
      )}
      <BrowserTabs sessionId={sessionId} browser={browser} />
      {needsFrames && settings?.desktop.nativeBrowser && (
        <StreamedNotice busy={moving} onMove={() => void moveToApp()} />
      )}
||||||| edf40d528
      <BrowserTabs sessionId={sessionId} browser={browser} />
=======
>>>>>>> upstream/main
      <div
        ref={measure}
        data-testid="browser-viewport"
        data-engine={browser.engine ?? undefined}
        data-viewport={
          browser.viewport
            ? `${browser.viewport.width}x${browser.viewport.height}@${browser.viewport.deviceScaleFactor}`
            : undefined
        }
        className="relative min-h-0 flex-1 overflow-hidden bg-background"
      >
        {native ? (
          <NativeBrowserView
            sessionId={sessionId}
            title={browser.activeTab?.title || "Session browser"}
            // The view paints over everything: it steps aside (a still of the page stays) so a
            // page dialog shows.
            covered={browser.dialogs.length > 0}
          />
        ) : (
          <BrowserCanvas
            onFrame={browser.onFrame}
            onInput={onInput}
            onStall={onStall}
            // Fill only when the page follows this panel; a preset or another viewer's size is
            // fitted inside instead of stretched.
            fit={mode === "fit" && browser.viewport?.mine ? "fill" : "contain"}
            title={browser.activeTab?.title || "Session browser"}
          />
        )}
        <PageDialogLayer
          dialogs={browser.dialogs}
          tabs={browser.tabs}
          activeTabId={activeId}
          onAnswer={onDialogAnswer}
        />
      </div>
    </div>
  );
}

<<<<<<< HEAD
/** The desktop window shows a streamed browser: slower, and some pages refuse its clicks. */
function StreamedNotice({ busy, onMove }: { busy: boolean; onMove: () => void }) {
  return (
    <div
      data-testid="browser-streamed"
      className="flex min-h-9 shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-xs"
    >
      <span className="min-w-0 flex-1 text-muted-foreground">
        You're seeing a slower, streamed copy of this page. Switching reloads it, and you may need
        to sign in again.
      </span>
      <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onMove}>
        {busy ? "Switching…" : "Use the app's browser"}
      </Button>
    </div>
  );
}

function BrowserTabs({ sessionId, browser }: { sessionId: string; browser: SessionBrowser }) {
  const client = useClient();
  if (browser.tabs.length < 2) return null;
  return (
    <div
      className="flex h-8 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-border px-2 scroll-thin"
      role="tablist"
      aria-label="Browser tabs"
    >
      {browser.tabs.map((t) => (
        <div
          key={t.tabId}
          className={cn(
            "group flex h-7 max-w-44 min-w-0 items-center gap-1 rounded-t-md border border-b-0 px-2 text-2xs",
            t.active
              ? "border-border bg-background text-foreground"
              : "border-transparent text-muted-foreground hover:bg-accent/50",
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={t.active}
            onClick={() =>
              void browser.run("Couldn't switch tabs", () =>
                client.browser.activateTab(sessionId, t.tabId),
              )
            }
            className="min-w-0 flex-1 truncate text-left"
            title={t.url}
          >
            {t.title || t.url}
          </button>
          <button
            type="button"
            aria-label={`Close ${t.title || t.url}`}
            onClick={() =>
              void browser.run("Couldn't close the tab", () =>
                client.browser.closeTab(sessionId, t.tabId),
              )
            }
            className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-accent touch:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

||||||| edf40d528
function BrowserTabs({ sessionId, browser }: { sessionId: string; browser: SessionBrowser }) {
  const client = useClient();
  if (browser.tabs.length < 2) return null;
  return (
    <div
      className="flex h-8 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-border px-2 scroll-thin"
      role="tablist"
      aria-label="Browser tabs"
    >
      {browser.tabs.map((t) => (
        <div
          key={t.tabId}
          className={cn(
            "group flex h-7 max-w-44 min-w-0 items-center gap-1 rounded-t-md border border-b-0 px-2 text-2xs",
            t.active
              ? "border-border bg-background text-foreground"
              : "border-transparent text-muted-foreground hover:bg-accent/50",
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={t.active}
            onClick={() =>
              void browser.run("Couldn't switch tabs", () =>
                client.browser.activateTab(sessionId, t.tabId),
              )
            }
            className="min-w-0 flex-1 truncate text-left"
            title={t.url}
          >
            {t.title || t.url}
          </button>
          <button
            type="button"
            aria-label={`Close ${t.title || t.url}`}
            onClick={() =>
              void browser.run("Couldn't close the tab", () =>
                client.browser.closeTab(sessionId, t.tabId),
              )
            }
            className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-accent touch:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  );
}

=======
>>>>>>> upstream/main
function ClosedState({ sessionId, browser }: { sessionId: string; browser: SessionBrowser }) {
  return (
    <div className="flex h-full items-center justify-center" data-testid="browser-closed">
      <EmptyState
        icon={<Globe />}
        title="The session browser is closed"
        action={
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => void browser.openBrowser()}>
              <Globe /> Open browser
            </Button>
            <DevServerMenu sessionId={sessionId} browser={browser} variant="button" />
          </div>
        }
      >
        It opens on its own when the agent uses a browser tool. Open it yourself to look at a dev
        server, and the agent will see the same page.
      </EmptyState>
    </div>
  );
}
