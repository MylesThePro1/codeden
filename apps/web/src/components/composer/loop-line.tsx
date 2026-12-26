import type { Session } from "@codeden/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useClient } from "@/lib/api";

/** "Repeats every 10 min, 3 of 100 runs done, next at 3:40 PM. Stop", while the session has a `/loop`. */
export function LoopLine({ session }: { session: Session }) {
  const client = useClient();
  const { data: loop, refetch } = useQuery({
    // A run or its turn ending changes the status; the interval catches an expiry.
    queryKey: ["loop", session.id, session.status],
    queryFn: () => client.getLoop(session.id),
    refetchInterval: (query) => (query.state.data ? 30_000 : false),
  });
  const stop = useMutation({
    mutationFn: () => client.stopLoop(session.id),
    onSuccess: () => refetch(),
    onError: (e) => toast.error("Couldn't stop the loop", { description: e.message }),
  });
  if (!loop) return null;
  const next = new Date(loop.nextRunAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const due = Date.parse(loop.nextRunAt) <= Date.now();
  return (
    <p className="mx-auto w-full max-w-(--thread-width) px-4 pb-1 text-xs text-muted-foreground sm:px-7">
      Repeats every {loop.intervalMin} min, {loop.runs} of {loop.maxRuns} runs done,{" "}
      {due ? "next when this session is ready" : `next at ${next}`}.{" "}
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground"
        disabled={stop.isPending}
        onClick={() => stop.mutate()}
      >
        Stop
      </button>
    </p>
  );
}
