import type { Project } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Archive, ArrowDown, ArrowUp, BookOpenText, Bot, Pin, PinOff, Settings2, Trash2, Workflow } from "lucide-react";
import { useProjectActions } from "@/lib/project-actions";
import type { RowMenuEntry } from "./row-menu";

/** Where a project sits in its group (pinned or not), for Move up / Move down. */
export interface GroupPosition {
  index: number;
  count: number;
}

/**
<<<<<<< HEAD
 * A project row's menu: its memory files, pin or unpin, keyboard-friendly moves within its
 * group, archive (confirmed by `ArchiveProjectDialog`) and, for a local project, delete
 * (confirmed by `DeleteProjectDialog`). `onDelete` is null where the folder isn't a local
 * registered one (a GitHub project's folder is a remote's checkout).
||||||| edf40d528
 * A project row's menu: its memory files, pin or unpin, keyboard-friendly moves within its
 * group, and archive, which `onArchive` confirms first (`ArchiveProjectDialog`).
=======
 * A project row's menu: its pages, pin or unpin, keyboard-friendly moves within its group,
 * and archive, which `onArchive` confirms first (`ArchiveProjectDialog`).
>>>>>>> upstream/main
 */
export function useProjectMenu(
  project: Project,
  position: GroupPosition,
  onArchive: () => void,
  onDelete: (() => void) | null,
): RowMenuEntry[] {
  const actions = useProjectActions();
  const navigate = useNavigate();
  const params = { projectId: project.id };
  return [
    {
      label: "Project manager",
      icon: <Bot />,
      onSelect: () => void navigate({ to: "/projects/$projectId/pm", params }),
    },
    {
      label: "Automations",
      icon: <Workflow />,
      onSelect: () => void navigate({ to: "/projects/$projectId/automations", params }),
    },
    {
      label: "Instructions",
      icon: <BookOpenText />,
      onSelect: () => void navigate({ to: "/projects/$projectId/memory", params }),
    },
    {
      label: "Settings",
      icon: <Settings2 />,
      onSelect: () =>
        void navigate({ to: "/projects/$projectId", params, search: { tab: "settings" } }),
    },
    "separator",
    {
      label: project.pinned ? "Unpin" : "Pin",
      icon: project.pinned ? <PinOff /> : <Pin />,
      onSelect: () => void actions.setPinned(project, !project.pinned),
    },
    "separator",
    {
      label: "Move up",
      icon: <ArrowUp />,
      disabled: position.index === 0,
      onSelect: () => void actions.moveTo(project.id, position.index - 1),
    },
    {
      label: "Move down",
      icon: <ArrowDown />,
      disabled: position.index >= position.count - 1,
      onSelect: () => void actions.moveTo(project.id, position.index + 1),
    },
    "separator",
    { label: "Archive project", icon: <Archive />, variant: "destructive", onSelect: onArchive },
    ...(onDelete
      ? [
          {
            label: "Delete project",
            icon: <Trash2 />,
            variant: "destructive" as const,
            onSelect: onDelete,
          },
        ]
      : []),
  ];
}
