import type { TranscriptSearchHit } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { TextSearch } from "lucide-react";
import { useState } from "react";
import { SnippetText } from "@/components/search/snippet-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ago } from "@/lib/format";
import { canSearchTranscripts, hitLinkSearch, promptHits, useTranscriptSearch } from "@/lib/search";

/**
 * In-session prompt jump (#91): search this session's prompts (the transcript FTS index,
 * filtered to the open session) and jump to the match, which opens the transcript at that
 * item and highlights it — the same rails a global search hit uses.
 */
export function PromptJump({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const navigate = useNavigate();
  const { data, error, searching } = useTranscriptSearch(q, { sessionId, limit: 20 });
  const hits = promptHits(data?.hits);

  const jump = (hit: TranscriptSearchHit) => {
    setOpen(false);
    void navigate({
      to: "/sessions/$sessionId",
      params: { sessionId },
      search: hitLinkSearch(hit),
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="Jump to a prompt in this session"
            >
              <TextSearch />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Jump to a prompt in this session</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-[min(24rem,90vw)] p-2">
        <Input
          autoFocus
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hits[0]) {
              e.preventDefault();
              jump(hits[0]);
            }
          }}
          placeholder="Jump to a prompt in this session…"
          aria-label="Jump to a prompt in this session"
        />
        <div className="max-h-72 overflow-y-auto scroll-thin pt-1.5">
          {!canSearchTranscripts(q) ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              Type at least 3 characters to search this session's prompts.
            </p>
          ) : error ? (
            <p className="px-2 py-2 text-xs text-status-failed">{error.message}</p>
          ) : hits.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              {searching ? "Searching…" : "No prompts match in this session."}
            </p>
          ) : (
            hits.map((hit) => (
              <button
                key={hit.itemId}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  jump(hit);
                }}
                className="block w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none"
              >
                <SnippetText
                  parts={hit.snippet}
                  className="line-clamp-2 text-[13px] leading-snug text-muted-foreground"
                />
                <span className="mt-0.5 block text-2xs text-muted-foreground/70" title={hit.ts}>
                  Prompt · {ago(hit.ts)}
                </span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
