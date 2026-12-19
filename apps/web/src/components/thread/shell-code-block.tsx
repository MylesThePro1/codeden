import { Play } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CodeBlock,
  CodeBlockCopyButton,
  CodeBlockDownloadButton,
  type CustomRendererProps,
  StreamdownContext,
} from "streamdown";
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
import { useClient } from "@/lib/api";
import { runInTerminal, shellCommand, TerminalRunContext } from "@/lib/terminal-run";

/**
 * A shell code block: Streamdown's own block and buttons, plus Run, which types the command into
 * the bottom terminal. Shown only where that terminal exists. Run is a shell command, so it first
 * asks the server's policy (the same classifier and read-only allowlist as the agent's commands):
 * a risky one needs the person's confirmation with its reason, and a read-only session refuses it.
 */
export function ShellCodeBlock({ code, isIncomplete, language, meta }: CustomRendererProps) {
  const { controls, lineNumbers } = useContext(StreamdownContext);
  const target = useContext(TerminalRunContext);
  const client = useClient();
  const [checking, setChecking] = useState(false);
  const [approval, setApproval] = useState<{ command: string; reason?: string } | null>(null);
  const [confirming, setConfirming] = useState<{ command: string; lines: number } | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const confirmed = useRef<string | null>(null);
  const showControls =
    controls !== false && (typeof controls !== "object" || controls.code !== false);
  const command = target ? shellCommand(language, code) : null;
  const lines = command ? command.split("\n").filter((l) => l.trim()).length : 0;
  const startLine = Number(meta?.match(/startLine=(\d+)/)?.[1]) || undefined;

  const run = (text: string) => runInTerminal(text);

  const onRun = async (text: string) => {
    if (!target || checking) return;
    setChecking(true);
    try {
      const res = await client.checkTerminalRun(target.sessionId, text);
      if (res.decision === "deny") {
        setDenied(res.reason ?? "This session can't run that command");
        return;
      }
      if (res.decision === "ask") {
        setApproval({ command: text, reason: res.reason });
        return;
      }
      if (lines > 1) setConfirming({ command: text, lines });
      else run(text);
    } catch (error) {
      toast.error("Couldn't check the command", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <CodeBlock
      code={code}
      language={language}
      isIncomplete={isIncomplete}
      lineNumbers={lineNumbers !== false && !/\bnoLineNumbers\b/.test(meta ?? "")}
      startLine={startLine}
    >
      {showControls && (
        <>
          <CodeBlockDownloadButton code={code} language={language} />
          <CodeBlockCopyButton />
          {command && (
            <>
              <button
                type="button"
                className="cursor-pointer p-1 text-muted-foreground transition-all hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                title="Run in terminal"
                aria-label="Run in terminal"
                disabled={isIncomplete || checking}
                onClick={() => void onRun(command)}
              >
                <Play aria-hidden="true" size={14} />
              </button>
              <AlertDialog
                open={approval !== null}
                onOpenChange={(open) => !open && setApproval(null)}
              >
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Run this command in the terminal?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {approval?.reason ?? "The policy flags this command."} It runs in the terminal
                      at the bottom, as if you typed it.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <pre className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-2xs whitespace-pre-wrap">
                    {approval?.command}
                  </pre>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => {
                        if (approval) run(approval.command);
                      }}
                    >
                      Run
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <AlertDialog
                open={confirming !== null}
                onOpenChange={(open) => !open && setConfirming(null)}
              >
                <AlertDialogContent
                  onCloseAutoFocus={(e) => {
                    // Run once the dialog has let go of focus, so the terminal keeps it.
                    const text = confirmed.current;
                    if (!text) return;
                    confirmed.current = null;
                    e.preventDefault();
                    run(text);
                  }}
                >
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      Run {confirming?.lines} lines in the terminal?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      They run one after another in the terminal at the bottom.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => {
                        confirmed.current = confirming?.command ?? null;
                      }}
                    >
                      Run
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              <AlertDialog open={denied !== null} onOpenChange={(open) => !open && setDenied(null)}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Can't run this command here</AlertDialogTitle>
                    <AlertDialogDescription>{denied}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Close</AlertDialogCancel>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
        </>
      )}
    </CodeBlock>
  );
}
