import type { LimitedAction, Session } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { ago, clockTime, until } from "@/lib/format";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The limited state (#89) in Session details: why the session stopped, when it resets (when
 * known), and the choices — snooze until the reset, resume at the reset or now (the server
 * re-checks the data policy and provider health first and refuses with the reason), or stop.
 * Shown only while the state stands; sending a message of your own ends it too.
 */
export function LimitedPanel({ session }: { session: Session }) {
  const client = useClient();
  const choose = useMutation({
    mutationFn: (action: LimitedAction) => client.limitedAction(session.id, action),
    onSuccess: (result, action) => {
      if (action === "resume_now" && result.limited?.blockedReason) {
        toast.warning("Couldn't resume yet", { description: result.limited.blockedReason });
      } else if (action === "stop") {
        toast("Session stopped");
      }
    },
    onError: (error) => toast.error("Couldn't do that", { description: message(error) }),
  });
  const limited = session.limited;
  if (!limited) return null;
  const pending = choose.isPending;
  const act = (action: LimitedAction) => choose.mutate(action);
  return (
    <section className="space-y-2 rounded-lg border border-status-waiting/40 bg-status-waiting/5 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-2xs font-medium tracking-wider text-status-waiting uppercase">
          Limited
        </h3>
        <span className="text-2xs text-muted-foreground">{ago(limited.since)}</span>
      </div>
      <p className="text-[13px] break-words">{limited.error.message}</p>
      <p className="text-2xs text-muted-foreground">
        {limited.resetsAt
          ? `Resets ${until(limited.resetsAt)} (${clockTime(limited.resetsAt)}).`
          : "No reset time known."}
      </p>
      {limited.blockedReason && (
        <p className="rounded-md bg-status-failed/10 px-2 py-1.5 text-[12px] text-status-failed">
          {limited.blockedReason}
        </p>
      )}
      <p className="text-2xs text-muted-foreground">
        {limited.choice === "snooze"
          ? limited.snoozedUntil
            ? `Snoozed until ${until(limited.snoozedUntil)} — queued messages wait, nothing is sent.`
            : "Snoozed — checked regularly; it lifts when the provider is back, and queued messages go then."
          : limited.choice === "resume_at_reset"
            ? "Will resume at the reset, re-checking the data policy and provider health first."
            : "Nothing more is sent until you choose."}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={pending || limited.choice === "snooze"}
          onClick={() => act("snooze")}
          data-testid="limited-snooze"
        >
          Snooze{limited.resetsAt ? " until reset" : ""}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={pending || limited.choice === "resume_at_reset"}
          onClick={() => act("resume_at_reset")}
          data-testid="limited-resume-at-reset"
        >
          Resume at reset
        </Button>
        <Button
          size="xs"
          disabled={pending}
          onClick={() => act("resume_now")}
          data-testid="limited-resume-now"
        >
          Resume now
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="text-destructive"
          disabled={pending}
          onClick={() => act("stop")}
          data-testid="limited-stop"
        >
          Stop
        </Button>
      </div>
    </section>
  );
}
