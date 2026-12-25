import {
  attachmentLimitBytes,
  DEFAULT_ATTACHMENT_LIMIT_MB,
  DEFAULT_ATTACHMENT_TOTAL_LIMIT_MB,
  type Session,
  type UserInputInit,
} from "@codeden/contracts";
import { FileIcon, ImageIcon, Paperclip } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClient } from "@/lib/api";
import { type MessageKey, useT } from "@/lib/i18n";
import { useSnapshotData } from "@/lib/queries";
import { useComposerBounds } from "@/lib/toast-placement";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";
import type { SpeechToText } from "@/lib/voice/engines";
import { type Draft, getDraft, useComposerStore } from "@/stores/composer";
import { AttachmentStrip, filesToAttachments, toInputAttachments } from "./attachments";
import { DictationStrip } from "./dictation-strip";
import { useDictation } from "./use-dictation";
import { VoiceButton } from "./voice-button";

/** The placeholder each role's composer shows, as a key in the message catalog. */
export const composerPlaceholderKeys: Record<Session["role"], MessageKey> = {
  orchestrator: "composer.orchestrator",
  pm: "composer.pm",
  agent: "composer.agent",
};

/** A draft can be sent with text, attachments or both. */
export const canSendDraft = (draft: Draft) =>
  draft.text.trim().length > 0 || draft.attachments.length > 0;

/** What sending the draft sends. */
export const draftInput = (draft: Draft): UserInputInit => ({
  text: draft.text.trim(),
  attachments: toInputAttachments(draft.attachments),
});

/**
 * Enter sends; Shift+Enter, Alt+Enter (Option+Enter on macOS) and IME composition keep typing.
 * Alt+Enter types its newline through `insertNewlineOnAltEnter`.
 */
export const isSendKey = (e: KeyboardEvent<HTMLTextAreaElement>) =>
  e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing;

/**
 * The composer's input box (§13), shared by session composers and the composer of a role
 * session that does not exist yet: text, image and file paste, drag-and-drop and the attach
 * button, the attachment strip and dictation (button and shortcuts, in the dictation language
 * from Settings, with what it hears shown live under the text). The draft lives in the
 * composer store under `draftKey`; callers add their own controls and handle keys, including
 * Enter to send.
 */
export function ComposerBox({
  draftKey,
  placeholder,
  onKeyDown,
  onCaret,
  textareaRef,
  combobox,
  menu,
  options,
  actions,
  children,
  dictationTarget,
  dictationEngine,
}: {
  draftKey: string;
  placeholder: string;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Gets the caret position whenever the text or selection changes. */
  onCaret?: (caret: number) => void;
  /** The textarea, for callers that move the caret. */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /**
   * Makes the box a combobox for a suggestion list in `menu`, so screen readers hear the list
   * open and close and the highlighted option: the listbox's id, whether it is open, and the
   * highlighted option's id (none when the list is empty).
   */
  combobox?: { listId: string; open: boolean; activeId?: string };
  /** Floating content above the box, such as the suggestion menu. */
  menu?: ReactNode;
  /** Controls after the attach button. */
  options?: ReactNode;
  /** Controls before the dictation button. */
  actions?: ReactNode;
  /** The send control, after the dictation button. */
  children: ReactNode;
  /** The session or project the box writes to, whose words dictation is told about. */
  dictationTarget?: { sessionId?: string; projectId?: string };
  /** Overrides the dictation engine from Settings (tests). */
  dictationEngine?: SpeechToText;
}) {
  const t = useT();
  const draft = useComposerStore((s) => getDraft(s, draftKey));
  const focusToken = useComposerStore((s) => s.focusToken);
  const { setText, addAttachments, removeAttachment, countUpload } = useComposerStore.getState();
  const dictationLanguage = useSnapshotData((s) => s.settings.voice.dictation.language, null);
  const attachmentLimitMb = useSnapshotData(
    (s) => s.settings.attachments.maxFileMb,
    DEFAULT_ATTACHMENT_LIMIT_MB,
  );
  const attachmentTotalLimitMb = useSnapshotData(
    (s) => s.settings.attachments.maxTotalMb,
    DEFAULT_ATTACHMENT_TOTAL_LIMIT_MB,
  );
  const client = useClient();
  const dictation = useDictation({
    baseText: draft.text,
    onText: (t) => setText(draftKey, t),
    language: dictationLanguage,
    target: dictationTarget,
    engine: dictationEngine,
  });
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? ownRef;
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const { coarse } = useViewport();
  const box = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  // Toasts are lifted clear of the box (its Send, Stop and pickers) wherever they would cover it.
  useComposerBounds(box);

  useEffect(() => {
    if (focusToken > 0) {
      ref.current?.focus();
      const end = ref.current?.value.length ?? 0;
      ref.current?.setSelectionRange(end, end);
    }
  }, [focusToken, ref]);

  const attach = async (files: File[]) => {
    if (files.length === 0) return;
    const perFile = attachmentLimitBytes(attachmentLimitMb);
    const tooLarge = files.filter((f) => f.size > perFile).map((f) => f.name || "A pasted file");
    if (tooLarge.length > 0) {
      toast.error(`Attachments are limited to ${attachmentLimitMb} MB each`, {
        description: `${tooLarge.join(", ")}. The limit is in Settings, Agent sessions.`,
      });
    }
    const within = files.filter((f) => f.size <= perFile);
    if (within.length === 0) return;
    const already = draft.attachments.reduce((n, a) => n + a.sizeBytes, 0);
    const adding = within.reduce((n, f) => n + f.size, 0);
    if (
      attachmentTotalLimitMb > 0 &&
      already + adding > attachmentLimitBytes(attachmentTotalLimitMb)
    ) {
      toast.error(`Attachments are limited to ${attachmentTotalLimitMb} MB per message`, {
        description: "Remove some, or raise the limit in Settings, Agent sessions.",
      });
      return;
    }
    const uploading = toast.loading(
      within.length === 1 ? "Attaching the file…" : "Attaching files…",
    );
    countUpload(draftKey, 1);
    try {
      const { attachments, failed } = await filesToAttachments(within, attachmentLimitMb, (file) =>
        client.uploadAttachment(file),
      );
      if (attachments.length > 0) addAttachments(draftKey, attachments);
      for (const f of failed) toast.error(`Couldn't attach ${f.name}`, { description: f.message });
    } catch (e) {
      toast.error("Couldn't attach the file", { description: (e as Error).message });
    } finally {
      countUpload(draftKey, -1);
      toast.dismiss(uploading);
    }
  };
  // Touch screens get a Photos / Files menu: a file input that takes any type hides the
  // phone's gallery, so the photos come from a second, image-only input.
  const attachButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="text-muted-foreground"
      onClick={coarse ? undefined : () => fileInput.current?.click()}
      aria-label={t("composer.attach")}
    >
      <Paperclip />
    </Button>
  );
  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return;
    e.preventDefault();
    void attach(files);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void attach(Array.from(e.dataTransfer.files));
  };

  return (
    <div className="mx-auto w-full max-w-(--thread-width) px-3 pb-3 sm:px-6 sm:pb-[var(--thread-space)]">
      <div className="relative">
        {menu}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: drop zone for files; the textarea and attach button stay keyboard accessible. */}
        <div
          ref={box}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "rounded-2xl border border-input bg-card shadow-[0_10px_30px_-18px] shadow-black/40 transition-[border-color,box-shadow] focus-within:border-primary/60 focus-within:shadow-[0_0_0_4px] focus-within:shadow-primary/[0.07]",
            dragging && "border-dashed border-primary/60 bg-primary/[0.03]",
          )}
        >
          <AttachmentStrip
            items={draft.attachments}
            onRemove={(id) => removeAttachment(draftKey, id)}
          />
          {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-expanded is only set with role="combobox", which supports it; the rule reads the textarea's implicit textbox role. */}
          <textarea
            ref={ref}
            value={draft.text}
            rows={1}
            onChange={(e) => {
              setText(draftKey, e.target.value);
              onCaret?.(e.target.selectionStart);
            }}
            onSelect={(e) => onCaret?.(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder}
            aria-label={t("composer.message")}
            role={combobox ? "combobox" : undefined}
            aria-autocomplete={combobox ? "list" : undefined}
            aria-expanded={combobox ? combobox.open : undefined}
            aria-controls={combobox?.open ? combobox.listId : undefined}
            aria-activedescendant={combobox?.open ? combobox.activeId : undefined}
            className="block max-h-64 min-h-[calc(2.5rem+var(--thread-space))] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[length:var(--reading-size)] leading-relaxed outline-none [field-sizing:content] placeholder:text-muted-foreground"
          />
          <DictationStrip dictation={dictation} />
          <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2.5">
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => void attach(Array.from(e.target.files ?? []))}
            />
            {/* Images only, no `capture`: phones open their photo picker (gallery) for it. */}
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => void attach(Array.from(e.target.files ?? []))}
            />
            {coarse ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>{attachButton}</DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="top">
                  <DropdownMenuItem onSelect={() => photoInput.current?.click()}>
                    <ImageIcon /> {t("composer.photos")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                    <FileIcon /> {t("composer.files")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>{attachButton}</TooltipTrigger>
                <TooltipContent>{t("composer.attachHint")}</TooltipContent>
              </Tooltip>
            )}
            {options}
            <div className="ml-auto flex items-center gap-1">
              {actions}
              <VoiceButton dictation={dictation} />
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
