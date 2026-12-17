import type { RemoteServer } from "@codeden/contracts";
import { BrowserWindow, session, shell } from "electron";
import { BOOT_BACKGROUND } from "./boot-page";
import { launchUrl } from "./connection";
import { applyContentSecurityPolicy } from "./content-security";
import { allowPermission, externalUrl, isServerUrl, redactToken } from "./security";

export interface RemoteWindowsOptions {
  log: (message: string) => void;
  /** True once the app is quitting: then the windows really close. */
  isQuitting: () => boolean;
}

interface Entry {
  window: BrowserWindow;
  url: string;
}

/** Each server's own persistent session: its sign-in stays there, apart from the local one. */
export function remotePartition(id: string): string {
  return `persist:codeden-remote-${id}`;
}

/**
 * One window per other CodeDen server (§17). It loads that server's own UI locked to its
 * origin, with its own session partition and no desktop preload or bridge: the page behaves as
 * it does in a browser tab of that server (its server-side folder picker, the runner's
 * browser), and can never call this app's local bridge. Closing hides it (like the local
 * window) so its notifications keep arriving; removing the server destroys it and clears its
 * saved sign-in.
 */
export class RemoteWindows {
  private readonly windows = new Map<string, Entry>();

  constructor(private readonly opts: RemoteWindowsOptions) {}

  async open(target: {
    server: RemoteServer;
    url: string;
    token: string | null;
  }): Promise<boolean> {
    const { server } = target;
    const origin = new URL(target.url).origin;
    const entry = this.windows.get(server.id);
    if (entry && !entry.window.isDestroyed()) {
      if (entry.url !== target.url) {
        entry.url = target.url;
        void this.load(entry.window, target);
      }
      entry.window.show();
      entry.window.focus();
      return true;
    }
    const window = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      show: false,
      title: `${server.name} — CodeDen`,
      autoHideMenuBar: process.platform !== "darwin",
      backgroundColor: BOOT_BACKGROUND.dark,
      webPreferences: {
        partition: remotePartition(server.id),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
        backgroundThrottling: false,
      },
    });
    const opened: Entry = { window, url: target.url };
    this.windows.set(server.id, opened);
    this.guard(window, origin, server.name);
    window.on("close", (event) => {
      if (this.opts.isQuitting()) return;
      event.preventDefault();
      window.hide();
    });
    window.on("closed", () => {
      if (this.windows.get(server.id) === opened) this.windows.delete(server.id);
    });
    window.once("ready-to-show", () => window.show());
    void this.load(window, target);
    return true;
  }

  /** Forget a server's window and its saved sign-in (cookies, storage, caches). */
  remove(id: string): void {
    const entry = this.windows.get(id);
    this.windows.delete(id);
    if (entry && !entry.window.isDestroyed()) entry.window.destroy();
    const partition = session.fromPartition(remotePartition(id));
    void partition.clearStorageData().catch((error) => {
      this.opts.log(`servers: could not clear the saved sign-in: ${String(error)}`);
    });
    void partition.clearAuthCache().catch(() => {});
  }

  destroyAll(): void {
    const entries = [...this.windows.values()];
    this.windows.clear();
    for (const entry of entries) {
      if (!entry.window.isDestroyed()) entry.window.destroy();
    }
  }

  private async load(
    window: BrowserWindow,
    target: { url: string; token: string | null },
  ): Promise<void> {
    const url = target.token
      ? launchUrl({ url: target.url, token: target.token }, "/")
      : new URL("/", target.url).href;
    try {
      await window.loadURL(url);
    } catch (error) {
      const message = redactToken(error instanceof Error ? error.message : String(error));
      this.opts.log(`servers: could not load a server window: ${message}`);
      await window.loadURL(errorPage(target.url, message)).catch(() => {});
    }
  }

  /**
   * Lock the window to the server's origin. Everything else opens in the system browser,
   * permissions are the UI's usual set and only for that origin, and its session gets
   * CodeDen's Content-Security-Policy. No certificate exception is ever made.
   */
  private guard(window: BrowserWindow, origin: string, name: string): void {
    const contents = window.webContents;
    const elsewhere = (url: string) => {
      const external = externalUrl(url);
      if (external && !isServerUrl(url, origin)) void shell.openExternal(external);
    };
    contents.setWindowOpenHandler(({ url }) => {
      elsewhere(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (isServerUrl(url, origin)) return;
      event.preventDefault();
      elsewhere(url);
    });
    contents.on("will-redirect", (event, url) => {
      if (isServerUrl(url, origin)) return;
      event.preventDefault();
      elsewhere(url);
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    const partition = contents.session;
    applyContentSecurityPolicy(partition, () => origin);
    partition.setPermissionRequestHandler((wc, permission, callback, details) => {
      const media = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
      const ok = allowPermission(permission, wc.getURL(), origin, media);
      if (!ok) this.opts.log(`servers: denied ${permission} to ${name}`);
      callback(ok);
    });
    partition.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      allowPermission(
        permission,
        requestingOrigin,
        origin,
        permission === "media" ? ["audio"] : [],
      ),
    );
  }
}

function errorPage(url: string, message: string): string {
  const body = `<!doctype html><meta charset="utf-8"><title>CodeDen</title>
    <body style="font-family:system-ui,sans-serif;background:${BOOT_BACKGROUND.dark};color:#e6e8eb;display:grid;place-items:center;height:100vh;margin:0">
    <main style="max-width:34rem;padding:1rem">
      <h1>This CodeDen server did not load</h1>
      <p>${escapeHtml(url)}</p>
      <p style="color:#9aa4af">${escapeHtml(message.slice(0, 500))}</p>
      <p style="color:#9aa4af">Check that the server is running and reachable, or remove it in Settings › App › Servers.</p>
    </main>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(body)}`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}
