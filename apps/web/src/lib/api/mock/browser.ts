import type {
  AppTestRun,
  AppTestRunRequest,
  BrowserServerMessage,
  BrowserTab,
} from "@codeden/contracts";
import type { BrowserApi, BrowserChannel, BrowserConnection } from "../feature-apis";
import { storefrontFrame } from "./fixtures/images";

const W = 1024;
const H = 640;

/** Render the SVG storefront frame to PNG base64 (frames carry JPEG/PNG only). */
function pngFrame(step: number, url: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL("image/png").split(",")[1] ?? null);
      };
      img.onerror = () => resolve(null);
      img.src = storefrontFrame(step, url);
    } catch {
      resolve(null);
    }
  });
}

/** One shared fake browser per mock client: a storefront dev server the agent is testing. */
function createMockBrowser() {
  let tabs: BrowserTab[] = [
    {
      tabId: "t1",
      url: "http://localhost:5173/products?category=Textiles",
      title: "Products · Hearth & Co.",
      active: true,
      loading: false,
      canGoBack: false,
      canGoForward: false,
    },
  ];
  let loaded: ReturnType<typeof setTimeout> | undefined;
  let step = 0;
  let nextTab = 1;
  /** Back/forward stacks per tab, so the history buttons behave as on the real browser. */
  const histories = new Map<string, { past: string[]; future: string[] }>();
  const historyOf = (tabId: string) => {
    const found = histories.get(tabId) ?? { past: [], future: [] };
    histories.set(tabId, found);
    return found;
  };
  const listeners = new Set<(m: BrowserServerMessage) => void>();
  const emit = (m: BrowserServerMessage) => {
    for (const l of listeners) l(m);
  };
  const active = () => tabs.find((t) => t.active) ?? tabs[0];
  const pushFrame = async () => {
    const tab = active();
    if (!tab) return;
    const data = await pngFrame(step, tab.url);
    if (data)
      emit({ type: "frame", mediaType: "image/png", data, width: W, height: H, tabId: tab.tabId });
  };
  const setTabs = (next: BrowserTab[]) => {
    tabs = next;
    emit({ type: "tabs", tabs });
    void pushFrame();
  };
  return {
    tabs: () => tabs,
    listeners,
    pushFrame,
    tick() {
      step += 1;
      // The fake agent works in bursts: two ticks acting, two idle.
      emit({ type: "agent", acting: step % 4 < 2 });
      void pushFrame();
    },
    /** Open `url` in the active tab; the page takes a moment to load, or until `stop`. */
    navigate(url: string) {
<<<<<<< HEAD
      const tab = active();
      if (!tab) return;
      const h = historyOf(tab.tabId);
      h.past.push(tab.url);
      h.future = [];
      setTabs(tabs.map((t) => (t === tab ? { ...t, url, title: url } : t)));
||||||| edf40d528
      const tab = active();
      if (!tab) return;
      setTabs(tabs.map((t) => (t === tab ? { ...t, url, title: url } : t)));
=======
      const id = active()?.tabId;
      const change = (to: Partial<BrowserTab>) =>
        setTabs(tabs.map((t) => (t.tabId === id ? { ...t, ...to } : t)));
      clearTimeout(loaded);
      change({ loading: true });
      loaded = setTimeout(
        () => change({ url, title: url, loading: false, canGoBack: true, canGoForward: false }),
        1_200,
      );
    },
    history(action: "back" | "forward" | "reload" | "stop") {
      clearTimeout(loaded);
      const moved = action === "back" || action === "forward";
      setTabs(
        tabs.map((t) =>
          t.active
            ? {
                ...t,
                loading: action === "reload",
                ...(moved
                  ? { canGoBack: action === "forward", canGoForward: action === "back" }
                  : {}),
              }
            : t,
        ),
      );
      if (action === "reload") {
        loaded = setTimeout(
          () => setTabs(tabs.map((t) => (t.active ? { ...t, loading: false } : t))),
          1_200,
        );
      }
>>>>>>> upstream/main
    },
    history(action: "back" | "forward" | "reload", tabId?: string) {
      const tab = tabId ? tabs.find((t) => t.tabId === tabId) : active();
      if (!tab) return "";
      if (action === "reload") return tab.url;
      const h = historyOf(tab.tabId);
      const target = action === "back" ? h.past.pop() : h.future.shift();
      if (!target) return tab.url;
      if (action === "back") h.future.unshift(tab.url);
      else h.past.push(tab.url);
      setTabs(tabs.map((t) => (t === tab ? { ...t, url: target, title: target } : t)));
      return target;
    },
    newTab(url = "about:blank") {
<<<<<<< HEAD
      const tab = { tabId: `t${++nextTab}`, url, title: url, active: true };
||||||| edf40d528
      const tab = { tabId: `t${tabs.length + 1}`, url, title: url, active: true };
=======
      const tab = {
        tabId: `t${tabs.length + 1}`,
        url,
        title: url === "about:blank" ? "" : url,
        active: true,
        canGoBack: false,
        canGoForward: false,
      };
>>>>>>> upstream/main
      setTabs([...tabs.map((t) => ({ ...t, active: false })), tab]);
      return tab;
    },
    activate(tabId: string) {
      setTabs(tabs.map((t) => ({ ...t, active: t.tabId === tabId })));
    },
    closeTab(tabId: string) {
      const rest = tabs.filter((t) => t.tabId !== tabId);
      histories.delete(tabId);
      if (rest.length && !rest.some((t) => t.active))
        rest[0] = { ...(rest[0] as BrowserTab), active: true };
      setTabs(rest);
    },
  };
}

/** The mock client's session browser: tabs, navigation and a live fake screencast. */
export function mockBrowserApi(): BrowserApi {
  const b = createMockBrowser();
  const ok = <T>(v: T) => Promise.resolve(v);
  let runs = 0;
  const saved: AppTestRun[] = [];
  const appTest = (request: AppTestRunRequest): AppTestRun => {
    const steps = request.steps ?? [
      { kind: "goto" as const, url: request.url ?? "http://localhost:5173/" },
      { kind: "assertText" as const, text: "Products" },
      { kind: "screenshot" as const, name: "products" },
    ];
    const at = new Date().toISOString();
    const run: AppTestRun = {
      id: `app-run-${++runs}`,
      sessionId: "s1",
      projectId: "p1",
      state: "passed",
      steps: steps.map((step, index) => ({
        index,
        kind: step.kind,
        status: "passed",
        durationMs: 40 + index * 25,
      })),
      screenshotRefs: steps.some((s) => s.kind === "screenshot") ? ["art-storefront"] : [],
      consoleSummary: { total: 3, errors: 0, warnings: 0 },
      networkFailures: [],
      startedAt: at,
      endedAt: at,
    };
    saved.unshift(run);
    return run;
  };
  return {
    openChannel(): BrowserChannel {
      const mine = new Set<(m: BrowserServerMessage) => void>();
      const relay = (m: BrowserServerMessage) => {
        for (const l of mine) l(m);
      };
      b.listeners.add(relay);
      const interval = setInterval(() => b.tick(), 1500);
      setTimeout(() => {
        relay({ type: "state", viewerId: "ui-mock", open: true, watching: true, tabs: b.tabs() });
        void b.pushFrame();
      }, 50);
      return {
        onMessage(l) {
          mine.add(l);
          return () => mine.delete(l);
        },
        onConnection(l: (s: BrowserConnection) => void) {
          l("open");
          return () => {};
        },
        input: () => b.tick(),
        watch: () => {},
        unwatch: () => {},
        open: () => {},
        // The mock storefront has a fixed size; the panel fits it inside.
        viewport: () => {},
        // The mock storefront never opens a dialog.
        dialog: () => true,
        close() {
          clearInterval(interval);
          b.listeners.delete(relay);
          mine.clear();
        },
      };
    },
    open: () => ok({ cdpUrl: null, tabs: b.tabs() }),
    close: () => ok(undefined),
    tabs: () => ok({ open: true, tabs: b.tabs() }),
    newTab: (_id, url) => ok({ tab: b.newTab(url) }),
    closeTab: (_id, tabId) => ok(b.closeTab(tabId)),
    activateTab: (_id, tabId) => ok(b.activate(tabId)),
    navigate: (_id, url) => {
      b.navigate(url);
      return ok({ url, status: 200 });
    },
<<<<<<< HEAD
    history: (_id, action, tabId) => ok({ url: b.history(action, tabId) }),
||||||| edf40d528
    history: () => ok({ url: b.tabs()[0]?.url ?? "" }),
=======
    history: (_id, action) => {
      b.history(action);
      return ok({ url: b.tabs().find((t) => t.active)?.url ?? "" });
    },
>>>>>>> upstream/main
    viewport: () => ok(undefined),
    openDevServer: (_id, port, path) =>
      ok({ tab: b.newTab(`http://localhost:${port}${path ?? "/"}`) }),
    devServers: () =>
      ok({
        servers: [
          { port: 5173, pid: 4120, url: "http://localhost:5173" },
          { port: 6006, pid: 4388, url: "http://localhost:6006" },
        ],
      }),
    runAppTest: (_id, request = {}) => ok({ run: appTest(request) }),
    appTests: () => ok({ runs: saved }),
  };
}
