import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  ArchiveRestore,
  ClipboardCopy,
  ExternalLink,
  FileDown,
  Link2,
  Pencil,
  Pin,
  PinOff,
  Square,
} from "lucide-react";
import { isSessionSnoozed, MARKDOWN_HINT, type SessionActions } from "@/lib/session-actions";
import type { RowMenuEntry } from "./row-menu";

function addHours(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function tomorrowMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

/**
 * A session row's menu: open, rename, copy link, copy or download as Markdown, pin/unpin,
 * snooze/unsnooze, stop (while working), archive or unarchive. "Snooze until…" asks
 * `startSnooze` for a custom time (the row opens its dialog).
 */
export function sessionMenuEntries(
  actions: SessionActions,
  startRename: () => void,
  startSnooze: () => void,
): RowMenuEntry[] {
  const snoozed = isSessionSnoozed({ snoozedUntil: actions.snoozedUntil });
  const entries: RowMenuEntry[] = [
    { label: "Open", icon: <ExternalLink />, onSelect: actions.open },
    { label: "Rename", icon: <Pencil />, onSelect: startRename, keepFocus: true },
    { label: "Copy link", icon: <Link2 />, onSelect: () => void actions.copyLink() },
    {
      label: "Copy as Markdown",
      hint: MARKDOWN_HINT,
      icon: <ClipboardCopy />,
      onSelect: actions.copyMarkdown,
    },
    {
      label: "Download as Markdown",
      hint: MARKDOWN_HINT,
      icon: <FileDown />,
      onSelect: actions.downloadMarkdown,
    },
    "separator",
    {
      label: actions.pinned ? "Unpin" : "Pin",
      icon: actions.pinned ? <PinOff /> : <Pin />,
      onSelect: actions.togglePin,
    },
  ];
  if (snoozed) {
    entries.push({
      label: "Unsnooze",
      icon: <AlarmClockOff />,
      onSelect: () => actions.snooze(null),
    });
  } else {
    entries.push(
      {
        label: "Snooze for 1 hour",
        icon: <AlarmClock />,
        onSelect: () => actions.snooze(addHours(1)),
      },
      {
        label: "Snooze until tomorrow",
        icon: <AlarmClock />,
        onSelect: () => actions.snooze(tomorrowMorning()),
      },
      { label: "Snooze until…", icon: <AlarmClock />, onSelect: startSnooze },
    );
  }
  if (actions.canStop) entries.push({ label: "Stop", icon: <Square />, onSelect: actions.stop });
  entries.push(
    "separator",
    actions.archived
      ? { label: "Unarchive", icon: <ArchiveRestore />, onSelect: actions.unarchive }
      : { label: "Archive", icon: <Archive />, onSelect: actions.archive },
  );
  return entries;
}
