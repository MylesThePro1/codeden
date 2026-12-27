import type { DenSnapshot } from "@codeden/contracts";
import { cn } from "cn";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { createPortal } from "react-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { plural } from "./model/words";

/** No factory's row is chosen, and not the one for all of them. */
const NONE = "none";

type Lamp = "needs" | "working" | "off" | "quiet";
interface Factory {
  id: string;
  name: string;
  lamp: Lamp;
  line: string;
}

const LAMPS: Record<Lamp, string> = {
  needs: "bg-primary shadow-[0_0_10px_1px] shadow-primary/60",
  working: "bg-status-running shadow-[0_0_10px_1px] shadow-status-running/60",
  off: "ring-1 ring-current opacity-45",
  quiet: "bg-current opacity-40",
};

/** Each factory, and how it is right now. */
function factoriesOf({ projects, items }: DenSnapshot): Factory[] {
  return projects.map(({ id, name, loopState, killSwitch, mergedToday }) => {
    const own = items.filter((i) => i.projectId === id);
    const working = own.filter((i) => i.working).length;
    const needs = own.filter((i) => i.need).length;
    const isOff = killSwitch || loopState === "stopped";
    const facts = [
      ...(needs > 0 ? [`${needs} ${needs === 1 ? "needs" : "need"} you`] : []),
      ...(isOff && working === 0 ? ["Stopped"] : []),
      ...(working > 0 ? [`${plural(working, "agent")} at work`] : []),
      ...(mergedToday > 0 ? [`${mergedToday} shipped today`] : []),
    ];
    return {
      id,
      name,
      lamp: needs > 0 ? "needs" : working > 0 ? "working" : isOff ? "off" : "quiet",
      line: facts.join(" · ") || "Quiet right now",
    };
  });
}

/**
 * Which factory the Den shows, beside its other controls and like them out of sight at rest: each
 * with how it is right now, all of them at once, and the way to a new one.
 */
export function ProjectMenu({
  into,
  snapshot,
  projectId,
  isNew,
  onShow,
  onNew,
  onOpenChange,
}: {
  /** The element every world places where it belongs (`WorldHost.controls`). */
  into: HTMLElement;
  snapshot: DenSnapshot;
  /** The one that is shown; null: all of them. */
  projectId: string | null;
  /** None of them: a new project is being set up. */
  isNew: boolean;
  onShow: (projectId: string | null) => void;
  onNew: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const factories = factoriesOf(snapshot);
  const only = factories.length === 1 ? factories[0] : undefined;
  const shown = isNew ? undefined : (only ?? factories.find((f) => f.id === projectId));
  const name = isNew ? "New project" : (shown?.name ?? "All factories");
  return createPortal(
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        className="inline-flex min-h-10 max-w-56 cursor-pointer items-center gap-1.5 rounded-full px-3"
        aria-label={`Showing ${name}. Switch factory`}
        data-testid="den-projects"
      >
        <span className="truncate">{name}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="center"
        sideOffset={10}
        collisionPadding={12}
        className="w-80 rounded-2xl p-1.5 shadow-2xl backdrop-blur-xl dark:bg-popover/90"
        data-testid="den-projects-menu"
        // The keyboard goes back to where one writes, not to a control that is about to fade.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DropdownMenuRadioGroup
          value={isNew ? NONE : (shown?.id ?? "")}
          onValueChange={(id) => onShow(id === "" ? null : id)}
        >
          {factories.map((f) => (
            <Row key={f.id} value={f.id} name={f.name} line={f.line} isShown={f === shown}>
              <span aria-hidden className={cn("size-2 rounded-full", LAMPS[f.lamp])} />
            </Row>
          ))}
          {!only && (
            <Row value="" name="All factories" line="Everything at once" isShown={!shown && !isNew}>
              <span aria-hidden className="grid grid-cols-2 gap-0.75">
                {["a", "b", "c", "d"].map((dot) => (
                  <span key={dot} className="size-1 rounded-full bg-current opacity-50" />
                ))}
              </span>
            </Row>
          )}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator className="mx-2 my-1.5" />
        <DropdownMenuItem
          className="min-h-13 cursor-pointer gap-3.5 rounded-xl px-3"
          onSelect={onNew}
          data-testid="den-new-project"
        >
          <span className="flex w-4 justify-center">
            <Plus aria-hidden className="size-4" />
          </span>
          <span>
            <span className="block text-sm font-medium">New project</span>
            <span className="block text-xs text-muted-foreground">
              Say what it is, and it gets set up
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
    into,
  );
}

function Row({
  value,
  name,
  line,
  isShown,
  children,
}: {
  value: string;
  name: string;
  line: string;
  isShown: boolean;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenuRadioItem
      value={value}
      className="min-h-13 cursor-pointer gap-3.5 rounded-xl px-3 [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden"
    >
      <span className="flex w-4 justify-center">{children}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="block truncate text-xs text-muted-foreground">{line}</span>
      </span>
      {isShown && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
    </DropdownMenuRadioItem>
  );
}
