import {
  DEFAULT_GOAL_MAX_ROUNDS,
  DEFAULT_GOAL_TOKEN_BUDGET,
  GOAL_OBJECTIVE_MAX,
  type GoalUserState,
  type SessionGoal,
  type SetSessionGoal,
} from "@codeden/contracts";
import { Target } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { TRIGGER_CLASS } from "./model-picker/trigger";

const LIVE = new Set(["active", "paused", "verifying"]);

/**
 * Verified Goal mode (#85) in the composer: set a checkable objective, and pause, resume
 * or stop its loop. After each turn CodeDen verifies the objective against evidence
 * (changed files, check results, open todos) and continues the session itself until it
 * is met or a cap — the token budget, the round cap, or the factory daily budget —
 * stops it. Shown for agent sessions that can change files.
 */
export function GoalToggle({
  goal,
  onSet,
  onState,
}: {
  goal?: SessionGoal | null;
  onSet: (goal: SetSessionGoal) => void;
  onState: (state: GoalUserState) => void;
}) {
  const [open, setOpen] = useState(false);
  const [objective, setObjective] = useState("");
  const [tokenBudget, setTokenBudget] = useState(String(DEFAULT_GOAL_TOKEN_BUDGET));
  const [rounds, setRounds] = useState(String(DEFAULT_GOAL_MAX_ROUNDS));

  const showDialog = () => {
    setObjective(goal?.objective ?? "");
    setTokenBudget(String(goal?.tokenBudget ?? DEFAULT_GOAL_TOKEN_BUDGET));
    setRounds(String(goal?.maxRounds ?? DEFAULT_GOAL_MAX_ROUNDS));
    setOpen(true);
  };
  const submit = () => {
    const text = objective.trim();
    if (!text) return;
    const tokens = Number(tokenBudget);
    const maxRounds = Number(rounds);
    onSet({
      objective: text,
      ...(Number.isFinite(tokens) && tokens > 0 ? { tokenBudget: Math.round(tokens) } : {}),
      ...(Number.isFinite(maxRounds) && maxRounds >= 1 ? { maxRounds: Math.round(maxRounds) } : {}),
    });
    setOpen(false);
  };

  const live = goal !== null && goal !== undefined && LIVE.has(goal.state);
  const label = !goal
    ? "Goal"
    : goal.state === "paused"
      ? "Goal paused"
      : goal.state === "verifying"
        ? "Goal verifying"
        : live
          ? `Goal ×${goal.round}/${goal.maxRounds}`
          : "Goal";
  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      className={cn(TRIGGER_CLASS, live && "bg-primary/10 text-primary hover:text-primary")}
      aria-label="Verified goal"
      aria-pressed={live}
      onClick={live ? undefined : showDialog}
    >
      <Target className="size-3.5" />
      {label}
    </Button>
  );

  return (
    <>
      {live && goal ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-80">
            <DropdownMenuLabel className="whitespace-normal">
              <span className="block text-[13px] font-normal">{goal.objective}</span>
              <span className="mt-1 block text-2xs font-normal text-muted-foreground">
                Round {goal.round} of {goal.maxRounds} · {goal.tokensSpent.toLocaleString()} of{" "}
                {goal.tokenBudget.toLocaleString()} tokens
                {goal.state === "paused" ? " · paused" : ""}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {goal.state === "paused" ? (
              <DropdownMenuItem onSelect={() => onState("active")}>Resume goal</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => onState("paused")}>Pause goal</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => onState("stopped")}>Stop goal</DropdownMenuItem>
            <DropdownMenuItem onSelect={showDialog}>Replace goal…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        trigger
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Verified goal</DialogTitle>
            <DialogDescription>
              After each turn, CodeDen checks this objective against evidence — changed files, check
              results and open todos, never the agent's prose — and continues the session until it
              is met or a cap stops it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="goal-objective">Objective</Label>
              <Textarea
                id="goal-objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                maxLength={GOAL_OBJECTIVE_MAX}
                rows={3}
                placeholder="Get the failing tests passing without changing the public API"
                autoFocus
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="goal-tokens">Token budget</Label>
                <Input
                  id="goal-tokens"
                  type="number"
                  min={1}
                  value={tokenBudget}
                  onChange={(e) => setTokenBudget(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="goal-rounds">Max rounds</Label>
                <Input
                  id="goal-rounds"
                  type="number"
                  min={1}
                  max={50}
                  value={rounds}
                  onChange={(e) => setRounds(e.target.value)}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={!objective.trim()}>
              Set goal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
