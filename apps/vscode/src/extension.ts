import * as vscode from "vscode";
import { CodeDenApi } from "./api";
import { type CodeDenNode, CodeDenTree } from "./tree";

const TOKEN_KEY = "codeden.token";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serverUrl(): string {
  const configured = vscode.workspace.getConfiguration("codeden").get<string>("serverUrl");
  return (configured || "http://127.0.0.1:4318").replace(/\/+$/, "");
}

export function activate(context: vscode.ExtensionContext): void {
  const tree = new CodeDenTree();
  const view = vscode.window.createTreeView("codeden.sessions", { treeDataProvider: tree });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "codeden.openWeb";
  status.text = "$(key) CodeDen";
  status.tooltip = 'CodeDen: run "CodeDen: Set Token" to connect';
  status.show();
  let timer: ReturnType<typeof setInterval> | undefined;

  context.subscriptions.push(view, status);

  /** The client for the stored token, or a clear error telling the user what to do. */
  const client = async (): Promise<CodeDenApi> => {
    const token = await context.secrets.get(TOKEN_KEY);
    if (!token) throw new Error('No CodeDen token yet. Run "CodeDen: Set Token".');
    return new CodeDenApi({ baseUrl: serverUrl(), token });
  };

  const refresh = async (quiet = false): Promise<void> => {
    try {
      const snapshot = await (await client()).snapshot();
      tree.setSnapshot(snapshot);
      view.message = undefined;
      status.text = "$(check) CodeDen";
      status.tooltip = `Connected to ${serverUrl()}`;
    } catch (error) {
      const message = messageOf(error);
      tree.setError(message);
      view.message = message;
      status.text = "$(alert) CodeDen";
      status.tooltip = message;
      if (!quiet) void vscode.window.showWarningMessage(message);
    }
  };

  const restartPolling = (): void => {
    if (timer) clearInterval(timer);
    timer = undefined;
    const seconds = vscode.workspace.getConfiguration("codeden").get<number>("pollSeconds") ?? 10;
    if (seconds <= 0) return;
    let polling = false;
    timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void refresh(true).finally(() => {
        polling = false;
      });
    }, seconds * 1000);
  };

  const answer = async (node: CodeDenNode | undefined, decision: "allow_once" | "deny") => {
    if (node?.kind !== "approval" || !node.item.sessionId || !node.item.requestId) {
      void vscode.window.showWarningMessage("Pick a pending approval first.");
      return;
    }
    try {
      await (await client()).respond(node.item.sessionId, node.item.requestId, decision);
      await refresh(true);
    } catch (error) {
      void vscode.window.showErrorMessage(messageOf(error));
    }
  };

  const pickSession = async (node: CodeDenNode | undefined): Promise<string | undefined> => {
    if (node?.kind === "session") return node.session.id;
    const sessions = tree.sessions();
    if (sessions.length === 1) return sessions[0]?.id;
    const picked = await vscode.window.showQuickPick(
      sessions.map((session) => ({ label: session.title ?? session.purpose, id: session.id })),
      { placeHolder: "Send to which CodeDen session?" },
    );
    return picked?.id;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("codeden.refresh", () => refresh()),

    vscode.commands.registerCommand("codeden.connect", async () => {
      try {
        const health = await (await client()).health();
        await refresh();
        void vscode.window.showInformationMessage(
          `CodeDen ${health.version} is running at ${serverUrl()}.`,
        );
      } catch (error) {
        void vscode.window.showWarningMessage(messageOf(error));
      }
    }),

    vscode.commands.registerCommand("codeden.setToken", async () => {
      const value = await vscode.window.showInputBox({
        title: "CodeDen token",
        password: true,
        ignoreFocusOut: true,
        prompt:
          "A scoped CodeDen token (#176). Until it lands, a local install token works for testing.",
      });
      if (!value?.trim()) return;
      await context.secrets.store(TOKEN_KEY, value.trim());
      await refresh();
    }),

    vscode.commands.registerCommand("codeden.openWeb", (node?: CodeDenNode) => {
      const path =
        node?.kind === "session" ? `/sessions/${encodeURIComponent(node.session.id)}` : "";
      return vscode.env.openExternal(vscode.Uri.parse(`${serverUrl()}${path}`));
    }),

    vscode.commands.registerCommand("codeden.sendMessage", async (node?: CodeDenNode) => {
      const sessionId = await pickSession(node);
      if (!sessionId) return;
      const text = await vscode.window.showInputBox({
        title: "Message to CodeDen",
        prompt: `Session ${sessionId}`,
        ignoreFocusOut: true,
      });
      if (!text?.trim()) return;
      try {
        const result = await (await client()).sendMessage(sessionId, text.trim());
        void vscode.window.showInformationMessage(`Message ${result.status}.`);
        await refresh(true);
      } catch (error) {
        void vscode.window.showErrorMessage(messageOf(error));
      }
    }),

    vscode.commands.registerCommand("codeden.approve", (node?: CodeDenNode) =>
      answer(node, "allow_once"),
    ),

    vscode.commands.registerCommand("codeden.deny", (node?: CodeDenNode) => answer(node, "deny")),

    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("codeden")) return;
      restartPolling();
      void refresh(true);
    }),

    {
      dispose: () => {
        if (timer) clearInterval(timer);
      },
    },
  );

  restartPolling();
  void refresh(true);
}

export function deactivate(): void {}
