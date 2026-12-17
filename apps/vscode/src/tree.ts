import * as vscode from "vscode";
import {
  type InboxItemSummary,
  type ProjectSummary,
  pendingApprovals,
  type SessionSummary,
  type Snapshot,
} from "./api";

export type CodeDenNode =
  | { kind: "group"; group: "approvals"; label: string }
  | { kind: "project"; project: ProjectSummary }
  | { kind: "session"; session: SessionSummary }
  | { kind: "approval"; item: InboxItemSummary };

/** Projects, their sessions and pending approvals, from the server's snapshot. */
export class CodeDenTree implements vscode.TreeDataProvider<CodeDenNode> {
  private readonly changed = new vscode.EventEmitter<CodeDenNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private snapshot: Snapshot | undefined;
  private error: string | undefined;

  setSnapshot(snapshot: Snapshot | undefined): void {
    this.snapshot = snapshot;
    this.error = undefined;
    this.changed.fire(undefined);
  }

  setError(message: string | undefined): void {
    this.error = message;
    this.snapshot = undefined;
    this.changed.fire(undefined);
  }

  sessions(): SessionSummary[] {
    return this.snapshot?.sessions ?? [];
  }

  getTreeItem(node: CodeDenNode): vscode.TreeItem {
    switch (node.kind) {
      case "group": {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
        item.contextValue = "group";
        item.iconPath = new vscode.ThemeIcon("shield");
        return item;
      }
      case "project": {
        const item = new vscode.TreeItem(
          node.project.name,
          vscode.TreeItemCollapsibleState.Expanded,
        );
        item.contextValue = "project";
        item.iconPath = new vscode.ThemeIcon("folder");
        item.tooltip = node.project.path;
        return item;
      }
      case "session": {
        const item = new vscode.TreeItem(
          node.session.title ?? node.session.purpose,
          vscode.TreeItemCollapsibleState.None,
        );
        item.contextValue = "session";
        item.description = node.session.status;
        item.iconPath = new vscode.ThemeIcon("comment-discussion");
        item.command = {
          command: "codeden.openWeb",
          title: "Open in CodeDen",
          arguments: [node],
        };
        return item;
      }
      case "approval": {
        const item = new vscode.TreeItem(node.item.title, vscode.TreeItemCollapsibleState.None);
        item.contextValue = "approval";
        item.description = "approval";
        item.iconPath = new vscode.ThemeIcon("bell");
        item.tooltip = node.item.body ?? node.item.title;
        return item;
      }
    }
  }

  getChildren(node?: CodeDenNode): CodeDenNode[] {
    if (this.error) return [];
    if (!node) {
      const approvals = this.snapshot ? pendingApprovals(this.snapshot) : [];
      const projects: CodeDenNode[] = (this.snapshot?.projects ?? []).map((project) => ({
        kind: "project",
        project,
      }));
      return approvals.length
        ? [
            { kind: "group", group: "approvals", label: `Approvals (${approvals.length})` },
            ...projects,
          ]
        : projects;
    }
    if (node.kind === "group") {
      return (this.snapshot ? pendingApprovals(this.snapshot) : []).map((item) => ({
        kind: "approval",
        item,
      }));
    }
    if (node.kind === "project") {
      return (this.snapshot?.sessions ?? [])
        .filter((session) => session.projectId === node.project.id && !session.archivedAt)
        .map((session) => ({ kind: "session", session }));
    }
    return [];
  }
}
