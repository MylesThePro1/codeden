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
import { MARKDOWN_HINT, type SessionActions } from "@/lib/session-actions";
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

function promptCustomSnooze(): string | null {
  const value = window.prompt("Snooze until (YYYY-MM-DD HH:MM, local time):");
  if (!value) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms) || ms <= Date.now()) {
    window.alert("Enter a future date and time.");
    return null;
  }
  return new Date(ms).toISOString();
}

/**
 * A session row's menu: open, rename, copy, pin/snooze, stop (while
 * working), archive or unarchive.
 */
export function sessionMenuEntries(
  actions: SessionActions,
  startRename: () => void,
): RowMenuEntry[] {
  const snoozed =
    typeof actions.snoozedUntil === "string" && Date.parse(actions.snoozedUntil) > Date.now();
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
    ...(snoozed
      ? [
          {
            label: "Unsnooze",
            icon: <AlarmClockOff />,
            onSelect: () => actions.snooze(null),
          } satisfies RowMenuEntry,
        ]
      : [
          {
            label: "Snooze for 1 hour",
            icon: <AlarmClock />,
            onSelect: () => actions.snooze(addHours(1)),
          } satisfies RowMenuEntry,
          {
            label: "Snooze until tomorrow",
            icon: <AlarmClock />,
            onSelect: () => actions.snooze(tomorrowMorning()),
          } satisfies RowMenuEntry,
          {
            label: "Snooze until…",
            icon: <AlarmClock />,
            onSelect: () => {
              const until = promptCustomSnooze();
              if (until) actions.snooze(until);
            },
          } satisfies RowMenuEntry,
        ]),
  ];
  if (actions.canStop) entries.push({ label: "Stop", icon: <Square />, onSelect: actions.stop });
  entries.push(
    "separator",
    actions.archived
      ? { label: "Unarchive", icon: <ArchiveRestore />, onSelect: actions.unarchive }
      : { label: "Archive", icon: <Archive />, onSelect: actions.archive },
  );
  return entries;
}
