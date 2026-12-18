import { isActiveSession, type Project, type Session } from "@codeden/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useProjectActions } from "@/lib/project-actions";
import { showsProject } from "@/lib/project-pages";
import { canStop } from "@/lib/session-availability";

/**
 * Confirms permanently deleting a local project's folder (#182), opened from its row menu.
 * Unlike Archive, this removes the folder itself, so the dialog names the exact absolute
 * path and asks twice: an explicit acknowledgement and the project's typed name. A project
 * with working or about-to-start sessions can't be deleted (they would carry on out of sight),
 * and the server refuses the same while any of them is active.
 */
export function DeleteProjectDialog({
  project,
  sessions,
  open,
  onOpenChange,
}: {
  project: Project;
  /** The project's sessions, as the sidebar has them. */
  sessions: Session[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const actions = useProjectActions();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [confirmation, setConfirmation] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = sessions.filter(isActiveSession);
  const working = active.length;
  const notStarted = active.some((s) => !canStop(s));
  const ready = acknowledged && confirmation === project.name && working === 0 && !busy;

  function setOpen(next: boolean) {
    if (busy) return;
    if (!next) {
      setConfirmation("");
      setAcknowledged(false);
    }
    onOpenChange(next);
  }

  async function remove() {
    setBusy(true);
    const onProject = showsProject(pathname, project.id, sessions);
    const done = await actions.deleteFolder(project, confirmation);
    setBusy(false);
    if (!done) return;
    setConfirmation("");
    setAcknowledged(false);
    onOpenChange(false);
    if (onProject) void navigate({ to: "/" });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {project.name} and its folder?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes the folder below and everything inside it. It cannot be undone,
            and nothing is moved to the recycle bin or trash. CodeDen keeps the project's session
            history by archiving the project record, not by keeping any files.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-3 text-sm">
          <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3">
            <p className="font-medium text-destructive">Folder to delete permanently:</p>
            <p className="mt-1 font-mono break-all">{project.path}</p>
          </div>
          <p className="text-muted-foreground">
            Everything in it is lost: source files, <span className="font-mono">.git</span> history,
            uncommitted changes, and files git ignores (build output,{" "}
            <span className="font-mono">.env</span>, caches). Check the path before you continue.
          </p>
          {working > 0 && (
            <p className="text-status-waiting" role="status">
              {working === 1
                ? "1 session is still working or waiting to start. Stop it first."
                : `${working} sessions are still working or waiting to start. Stop them first.`}
              {notStarted && " A session that hasn't started yet has no Stop: archive it instead."}
            </p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              disabled={busy}
              className="mt-0.5 size-4 shrink-0 accent-destructive"
            />
            <span>
              I understand that the folder and everything in it are permanently deleted, not
              archived.
            </span>
          </label>
          <label className="block space-y-1.5">
            <span>
              Type <strong className="font-mono">{project.name}</strong> to confirm.
            </span>
            <input
              type="text"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
              aria-label={`Type ${project.name} to confirm permanent deletion`}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            CodeDen refuses linked folders, protected locations and paths that overlap another
            project. If the disk refuses part of the removal, it says so: some files may already be
            gone and the project stays registered.
          </p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!ready}
            onClick={(event) => {
              // Stay open until the server has answered; a failure keeps the dialog.
              event.preventDefault();
              void remove();
            }}
          >
            {busy ? "Deleting…" : "Delete folder permanently"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
