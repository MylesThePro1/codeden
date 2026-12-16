import type { AppTestRun, AppTestStepResult } from "@codeden/contracts";
import { Check, ChevronDown, ChevronUp, ExternalLink, Minus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";

function StepIcon({ status }: { status: AppTestStepResult["status"] }) {
  if (status === "passed") return <Check className="size-3 text-status-done" />;
  if (status === "failed") return <X className="size-3 text-status-failed" />;
  return <Minus className="size-3 text-muted-foreground" />;
}

/**
 * The last app test run, under the browser toolbar: the verdict, each step with its bounded
 * detail, and links to the screenshot artifacts it saved.
 */
export function AppTestResult({ run, onDismiss }: { run: AppTestRun; onDismiss: () => void }) {
  const client = useClient();
  const [open, setOpen] = useState(true);
  const passed = run.steps.filter((s) => s.status === "passed").length;
  const dot =
    run.state === "passed"
      ? "bg-status-done"
      : run.state === "failed"
        ? "bg-status-failed"
        : "bg-status-waiting";
  return (
    <div
      className="shrink-0 border-b border-border bg-muted/20 text-2xs"
      data-testid="app-test-result"
    >
      <div className="flex h-8 items-center gap-2 px-2">
        <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
        <span className="shrink-0 font-medium">App test {run.state}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {passed}/{run.steps.length} steps · {run.consoleSummary.errors} console errors ·{" "}
          {run.networkFailures.length} network failures
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={open ? "Collapse app test result" : "Expand app test result"}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronUp /> : <ChevronDown />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss app test result"
          onClick={onDismiss}
        >
          <X />
        </Button>
      </div>
      {open && (
        <div className="max-h-44 overflow-y-auto px-2 pb-2 scroll-thin">
          {run.error && <p className="pb-1 text-status-failed">{run.error}</p>}
          <ol>
            {run.steps.map((step) => (
              <li key={step.index} className="flex items-baseline gap-1.5 py-0.5">
                <StepIcon status={step.status} />
                <span className="shrink-0 font-mono text-muted-foreground">
                  {step.index + 1}. {step.kind}
                </span>
                {step.detail && (
                  <span className="min-w-0 flex-1 truncate" title={step.detail}>
                    {step.detail}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-muted-foreground">{step.durationMs}ms</span>
              </li>
            ))}
          </ol>
          {run.screenshotRefs.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {run.screenshotRefs.map((id, index) => (
                <a
                  key={id}
                  href={client.artifactUrl(id)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-accent"
                >
                  <ExternalLink className="size-3" /> Screenshot {index + 1}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
