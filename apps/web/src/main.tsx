import "@/lib/zod-jitless";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppErrorBoundary } from "@/components/common/app-error-boundary";
import { preloadMarkdown } from "@/components/thread/markdown";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiRequestError, ClientProvider, createClient } from "@/lib/api";
import { installClipboardFallback } from "@/lib/clipboard";
import { notifyCopyFailed } from "@/lib/copy";
import { detectLanguage, hasChosenLanguage, I18nProvider } from "@/lib/i18n";
import { onOpenLocalWork, platform } from "@/lib/platform";
import { useSnapshotData } from "@/lib/queries";
import { startRealtime } from "@/lib/realtime";
import { startThemeSync } from "@/lib/theme/sync";
import { router } from "@/router";
import { applyTheme, useThemeStore } from "@/stores/theme";
import "./index.css";

/**
 * What the entry sets up per run: the React root (one per page load), the query cache and
 * client behind it, and what the run subscribed to outside React. A dev hot update runs
 * this module again on the same page; the boot survives that on `globalThis` (under a
 * registered symbol, so a re-evaluated module finds it), so the second run re-renders the
 * same root and replaces the first run's subscriptions instead of remaking everything —
 * a second `createRoot` on a live `#root` throws `removeChild` into the error boundary,
 * and doubled realtime/theme subscriptions leak sockets and listeners (#664). A full page
 * reload clears it naturally: a fresh realm boots fresh.
 */
interface Boot {
  root: Root;
  client: ReturnType<typeof createClient>;
  queryClient: QueryClient;
  running: (() => void)[];
}

const BOOT_KEY = Symbol.for("codeden.web.boot");

function makeBoot(container: HTMLElement): Boot {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        refetchOnWindowFocus: false,
        // Client errors (missing route, bad request, no checkpoints yet) won't fix themselves.
        retry: (count, error) =>
          !(error instanceof ApiRequestError && error.status >= 400 && error.status < 500) &&
          count < 2,
      },
    },
  });
  return { root: createRoot(container), client: createClient(), queryClient, running: [] };
}

function boot(): Boot {
  const container = document.getElementById("root");
  if (!container) throw new Error("Missing #root");
  const realm = globalThis as { [BOOT_KEY]?: Boot };
  const existing = realm[BOOT_KEY];
  if (!existing) {
    const fresh = makeBoot(container);
    realm[BOOT_KEY] = fresh;
    return fresh;
  }
  // A hot update's run: stop the last run's subscriptions so one realtime and one theme
  // sync stay running, then this run registers its own below.
  existing.running.splice(0).forEach((stop) => {
    stop();
  });
  return existing;
}

const { client, queryClient, root, running } = boot();

/** The browser's language, read once: detection is only ever an initial default. */
const detectedLanguage = detectLanguage();

/**
 * Feeds the saved language to the UI. The saved setting wins, except that the browser's
 * language stands in while it is still the untouched default ("en") and the user has never
 * picked one in this browser.
 */
function I18nBridge({ children }: { children: ReactNode }) {
  const saved = useSnapshotData((s) => s.settings.appearance.language, "en");
  const language = hasChosenLanguage() || saved !== "en" ? saved : detectedLanguage;
  return <I18nProvider language={language}>{children}</I18nProvider>;
}

applyTheme(useThemeStore.getState());
// `system` follows the OS while the app is open.
const darkMode = window.matchMedia("(prefers-color-scheme: light)");
const onDarkModeChange = (e: MediaQueryListEvent) =>
  useThemeStore.setState({ systemDark: !e.matches });
darkMode.addEventListener("change", onDarkModeChange);
running.push(
  useThemeStore.subscribe(applyTheme),
  () => darkMode.removeEventListener("change", onDarkModeChange),
  startRealtime(client, queryClient),
  startThemeSync(client, queryClient),
  // `codeden://` links opened while the desktop app runs (§17).
  platform.onNavigate((path) => router.history.push(path)),
);
// Phones on the LAN use plain http, where browsers hide the Clipboard API; code block copy
// buttons in rendered markdown call it directly.
installClipboardFallback(notifyCopyFailed);
onOpenLocalWork(({ projectId, number }) => {
  void router.navigate({
    to: "/projects/$projectId",
    params: { projectId },
    search: { tab: "github", work: number },
  });
});

root.render(
  <StrictMode>
    <AppErrorBoundary>
      <ClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={300}>
            <I18nBridge>
              <RouterProvider router={router} />
            </I18nBridge>
          </TooltipProvider>
        </QueryClientProvider>
      </ClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);

// The markdown renderer (Streamdown, its parsers and Shiki) stays out of the entry: fetch it
// as soon as the first render is under way, so transcripts rarely wait for it. It memoizes
// its loader, so a hot update's re-run adds nothing.
setTimeout(() => void preloadMarkdown(), 0);

// Pages people open from anywhere: fetch their code once the app has settled, so the first
// click doesn't wait for it (a touch screen has no hover to preload on). A failed fetch is
// asked for again on opening.
setTimeout(() => {
  const preload = () => {
    void router
      .preloadRoute({ to: "/settings/$section", params: { section: "general" } })
      .catch(() => undefined);
    void router.preloadRoute({ to: "/inbox" }).catch(() => undefined);
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(preload, { timeout: 5000 });
  else preload();
}, 2000);
