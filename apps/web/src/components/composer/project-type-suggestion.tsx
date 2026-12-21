import type { ProjectTypeSuggestion } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";

/** Dismissals remembered per project and type in this browser (like the MCP notice, §7). */
const dismissedKey = (projectId: string, type: string) =>
  `codeden.project-type-dismissed:${projectId}:${type}`;

/**
 * A detected project type (#103): "Detected: Paper plugin (paper-plugin.yml) — apply starter
 * checks?" with the starter snippet editable before it is applied. Nothing is written until the
 * owner applies it; dismissing it is remembered for this project in this browser.
 */
export function ProjectTypeSuggestionCard({
  projectId,
  suggestion,
}: {
  projectId: string;
  suggestion: ProjectTypeSuggestion;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = dismissedKey(projectId, suggestion.type);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const [text, setText] = useState(suggestion.snippet);
  const apply = useMutation({
    mutationFn: () => client.applyProjectTypeSnippet(projectId, text),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["project-checks", projectId] });
    },
  });
  if (dismissed) return null;
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border bg-card px-3 py-2"
      data-testid="project-type-suggestion"
    >
      <p className="flex items-start gap-1.5 text-xs text-foreground">
        <Sparkles className="mt-px size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          Detected: {suggestion.label} ({suggestion.evidence.join(", ")}) — apply starter checks?
          <span className="text-muted-foreground">
            {" "}
            Edit the snippet, then apply; templates surveyed {suggestion.surveyDate}.
          </span>
        </span>
      </p>
      <textarea
        aria-label="Starter .codeden/project.json checks"
        className="w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-2xs"
        rows={7}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {apply.isError && (
        <p role="alert" className="text-2xs text-destructive">
          {(apply.error as Error).message}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={apply.isPending}
          onClick={() => apply.mutate()}
        >
          Apply starter checks
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            try {
              localStorage.setItem(key, "1");
            } catch {
              // Private mode: the dismissal lasts for this page load only.
            }
            setDismissed(true);
          }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
