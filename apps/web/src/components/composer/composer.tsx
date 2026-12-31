import { parseLoopCommand, type Session, type UserInputInit } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowUp, ListPlus, Square, Zap } from "lucide-react";
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type SendMode, useClient } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { useProjectArchived, useSnapshotData } from "@/lib/queries";
import { sendToSession } from "@/lib/send-to-session";
import { isTyping, matchesCombo, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { getDraft, useComposerStore } from "@/stores/composer";
import {
  ComposerBox,
  canSendDraft,
  composerPlaceholderKeys,
  draftInput,
  isSendKey,
} from "./composer-box";
import { insertNewlineOnAltEnter } from "./composer-newline.fork";
import { LoopLine } from "./loop-line";
import { SessionOptions } from "./session-options";
import {
  type Suggestion,
  SuggestionMenu,
  suggestionOptionId,
  suggestionStatus,
} from "./suggestion-menu";
import { applyTrigger } from "./trigger";
import { type SuggestionSource, useSuggestions } from "./use-suggestions";

/**
 * The composer (§13): text, attachments, `@` mentions, `/` commands, the options slot (pickers),
 * queue or steer and stop while a turn runs, dictation and the send keys. The same component
 * serves a session (`SessionComposer`) and the New session draft, where nothing runs yet; the
 * draft lives in the composer store under `draftKey`, and `onSend` decides what sending does.
 */
export function Composer({
  draftKey,
  source,
  placeholder,
  options,
  running = false,
  stoppable = false,
  canSteer = false,
  sending,
  onSend,
  onStop,
}: {
  draftKey: string;
  /** Where `@` and `/` suggestions come from. */
  source: SuggestionSource;
  placeholder: string;
  /** Pickers after the attach button. */
  options: ReactNode;
  /** A turn is running: sending queues or steers, and an empty composer offers Stop. */
  running?: boolean;
  /**
   * Something Stop ends runs between turns (the session's checks): an empty composer offers
   * Stop, and sending still starts a turn.
   */
  stoppable?: boolean;
  /** The provider can steer a running turn. */
  canSteer?: boolean;
  /** A send is in flight: the send button waits (Enter still calls `onSend`). */
  sending: boolean;
  onSend: (input: UserInputInit, mode: SendMode) => void;
  onStop?: () => void;
}) {
  const draft = useComposerStore((s) => getDraft(s, draftKey));
  const { setText } = useComposerStore.getState();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [mode, setMode] = useState<Exclude<SendMode, "send">>("queue");
  const suggestions = useSuggestions(source, draft.text, caret);
  const listId = useId();
  const activeItem = suggestions.items[suggestions.active];

  const canSend = canSendDraft(draft);
  const submit = (override?: SendMode) => {
    if (!canSend) return;
    onSend(draftInput(draft), override ?? (running ? (canSteer ? mode : "queue") : "send"));
  };

  const pick = async (s: Suggestion) => {
    const trig = suggestions.trigger;
    if (!trig) return;
    let insert = s.insert;
    if (s.resolveInsert) {
      try {
        insert = await s.resolveInsert();
      } catch (e) {
        toast.error(
          trig.kind === "item" ? "Couldn't reference that item" : "Couldn't attach that thread",
          { description: (e as Error).message },
        );
        return;
      }
    }
    const current = getDraft(useComposerStore.getState(), draftKey).text;
    const next = applyTrigger(current, caret, trig, insert);
    setText(draftKey, next.text);
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  // Esc stops like the Stop button: from this composer, or with focus outside any text field.
  // Whatever takes Esc first (the suggestions, a dialog, menu or popover) marks it handled, so
  // one press never does both: a held Esc's repeats don't count, nor one that ends IME input
  // (Safari reports that one with keyCode 229 rather than isComposing).
  const canStop = (running || stoppable) && onStop !== undefined;
  const stopNow = useEffectEvent(() => onStop?.());
  useEffect(() => {
    if (!canStop) return;
    const combo = shortcut("stopEsc").combo;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!matchesCombo(e, combo) || e.defaultPrevented || e.repeat) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (isTyping(e.target) && e.target !== ref.current) return;
      e.preventDefault();
      stopNow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canStop]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // An open menu takes the first Esc, even when it only says "No matches".
    if (suggestions.open && e.key === "Escape") {
      e.preventDefault();
      suggestions.dismiss();
      return;
    }
    if (suggestions.open && suggestions.items.length > 0) {
      const n = suggestions.items.length;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        suggestions.setActive((suggestions.active + 1) % n);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        suggestions.setActive((suggestions.active - 1 + n) % n);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const s = suggestions.items[suggestions.active];
        if (s) void pick(s);
        return;
      }
    }
    if (matchesCombo(e.nativeEvent, shortcut("stop").combo) && (running || stoppable) && onStop) {
      e.preventDefault();
      onStop();
      return;
    }
    insertNewlineOnAltEnter(e);
    if (isSendKey(e)) {
      e.preventDefault();
      submit(running && canSteer && (e.ctrlKey || e.metaKey) ? "steer" : undefined);
    }
  };

  return (
    <ComposerBox
      draftKey={draftKey}
      placeholder={placeholder}
      dictationTarget={
        source.kind === "session"
          ? { sessionId: source.sessionId }
          : { projectId: source.projectId }
      }
      onKeyDown={onKeyDown}
      onCaret={setCaret}
      textareaRef={ref}
      combobox={{
        listId,
        open: suggestions.open,
        activeId: activeItem && suggestionOptionId(listId, activeItem),
      }}
      menu={
        <>
          {suggestions.open && (
            <SuggestionMenu
              id={listId}
              title={suggestions.title}
              items={suggestions.items}
              active={suggestions.active}
              onHover={suggestions.setActive}
              onPick={(s) => void pick(s)}
            />
          )}
          {/* Always mounted, so screen readers pick up the count the moment the menu opens. */}
          <span role="status" className="sr-only">
            {suggestionStatus(
              suggestions.open,
              suggestions.loading,
              suggestions.items.length,
              suggestions.trigger,
            )}
          </span>
        </>
      }
      options={options}
      actions={
        running &&
        canSteer && (
          <div className="mr-1 flex h-7 items-center rounded-lg border border-border p-0.5 pointer-coarse:h-10">
            {(["queue", "steer"] as const).map((m) => (
              <Tooltip key={m}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={mode === m}
                    aria-label={m === "queue" ? "Queue" : "Steer"}
                    onClick={() => setMode(m)}
                    className={cn(
                      "flex h-full items-center rounded-md px-1.5 text-muted-foreground transition-colors hover:text-foreground pointer-coarse:px-3",
                      mode === m && "bg-accent text-foreground",
                    )}
                  >
                    {m === "queue" ? (
                      <ListPlus className="size-3.5" />
                    ) : (
                      <Zap className="size-3.5" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-56">
                  {m === "queue"
                    ? "Queue: send your message after the running turn ends"
                    : "Steer: send it into the running turn now (Ctrl Enter)"}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        )
      }
    >
      {(running || stoppable) && !canSend && onStop ? (
        <Button
          size="icon-sm"
          variant="secondary"
          className="rounded-full"
          onClick={onStop}
          aria-label="Stop"
        >
          <Square className="size-3 fill-current" />
        </Button>
      ) : (
        <Button
          size="icon-sm"
          className="rounded-full transition-transform hover:scale-105"
          onClick={() => submit()}
          disabled={!canSend || sending}
          aria-label={running ? (canSteer ? `${mode} message` : "Queue message") : "Send"}
        >
          {running ? mode === "steer" && canSteer ? <Zap /> : <ListPlus /> : <ArrowUp />}
        </Button>
      )}
    </ComposerBox>
  );
}

/** The composer of a session: sends, queues or steers, stops a turn, and edits its options. */
export const SessionComposer = memo(function SessionComposer({
  session,
  running,
  checking = false,
}: {
  session: Session;
  running: boolean;
  /** The session's checks are running after its turn (§9 Project checks): Stop ends them. */
  checking?: boolean;
}) {
  const client = useClient();
  const t = useT();
  const providers = useSnapshotData((s) => s.runner.providers, []);
  const archived = useProjectArchived(session.projectId);
  const { releaseDraft, restoreDraft, setText, takeDraft } = useComposerStore.getState();
  const provider = providers.find((p) => p.id === session.provider);
  const queryClient = useQueryClient();

  // The draft leaves the composer at submit time, but its attachment previews are only
  // released once the send succeeds: a failed send puts the whole draft back.
  const send = useMutation({
    mutationFn: async ({ sendMode, input }: { sendMode: SendMode; input: UserInputInit }) => {
      const loop = parseLoopCommand(input.text);
      if (!loop) return sendToSession(client, session, input, sendMode);
      if (loop.action === "invalid") throw new Error(loop.message);
      if (input.attachments?.length) throw new Error("/loop repeats text only.");
      if (loop.action === "stop") await client.stopLoop(session.id);
      else await client.startLoop(session.id, loop);
      await queryClient.invalidateQueries({ queryKey: ["loop", session.id] });
    },
    onMutate: () => ({ draft: takeDraft(session.id) }),
    onSuccess: (_d, { sendMode }, context) => {
      releaseDraft(context.draft);
      // Queued messages show in the tray above the composer.
      if (sendMode === "steer") toast("Sent to the running turn");
    },
    onError: (e, { input }, context) => {
      if (context) restoreDraft(session.id, context.draft);
      else setText(session.id, input.text);
      toast.error("Message not sent", { description: e.message });
    },
  });
  const stop = useMutation({ mutationFn: () => client.interrupt(session.id) });

  // The server refuses input to an archived project's sessions: say so instead of a composer.
  if (archived) {
    return (
      <div className="mx-auto w-full max-w-(--thread-width) px-3 pb-3 sm:px-6 sm:pb-5">
        <div
          role="status"
          className="flex items-center gap-2 rounded-2xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
        >
          <Archive className="size-4 shrink-0" />
          <span>
            This project is archived, so its sessions are read-only. Add its folder again to restore
            it.
          </span>
        </div>
      </div>
    );
  }

  return (
    <>
      <LoopLine session={session} />
      <Composer
        draftKey={session.id}
        source={{ kind: "session", sessionId: session.id }}
        placeholder={
          session.status === "waiting" && running
            ? t("composer.queueWhileWaiting")
            : running
              ? t("composer.queueOrSteer")
              : t(composerPlaceholderKeys[session.role])
        }
        options={<SessionOptions session={session} running={running} />}
        running={running}
        stoppable={checking}
        canSteer={provider?.capabilities.steer ?? false}
        sending={send.isPending}
        onSend={(input, sendMode) => send.mutate({ sendMode, input })}
        onStop={() => stop.mutate()}
      />
    </>
  );
});
