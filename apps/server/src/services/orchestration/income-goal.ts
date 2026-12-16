import {
  type IncomeGoal,
  type IncomeGoalProgress,
  incomeGoalProgress,
  type SetIncomeGoalRequest,
  type Settings,
  type UpdateIncomeFigureRequest,
} from "@codeden/contracts";
import type { SettingsStore } from "../../settings-store";
import { badRequest } from "../errors";

export interface IncomeGoalDeps {
  settings: Pick<SettingsStore, "get" | "update">;
  /** Announce the new settings to clients, as the settings route does (`settings.updated`). */
  publish: (settings: Settings) => void;
  /** Scripted in tests; the wall clock otherwise. */
  now?: () => number;
}

/**
 * The Control page income goal (#37): the owner's target and the figure they paste from their
 * source. Only the owner changes either — these run behind the owner-only HTTP routes and no
 * MCP tool reaches them, so no agent can edit the goal or the figure. The pasted time is
 * stamped here, never taken from the request, and no secret is accepted or stored: the source
 * today is a manual value, not a credential.
 */
export class IncomeGoalService {
  constructor(private readonly deps: IncomeGoalDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Current progress, judged at `at` (the wall clock unless a test scripts it). */
  status(at?: number): IncomeGoalProgress {
    return incomeGoalProgress(this.deps.settings.get().incomeGoal, at ?? this.now());
  }

  /** Save the goal; the pasted figure and its source stay as they are. */
  setGoal(req: SetIncomeGoalRequest): IncomeGoalProgress {
    const goal = this.deps.settings.get().incomeGoal;
    return this.save({
      ...goal,
      goalAmount: req.goalAmount,
      period: req.period,
      currency: req.currency,
    });
  }

  /**
   * Paste the source's current value (or clear it with null). The server stamps when it was
   * pasted, so a figure's age is the time since the owner pasted it, never a client claim.
   */
  updateFigure(req: UpdateIncomeFigureRequest): IncomeGoalProgress {
    const goal = this.deps.settings.get().incomeGoal;
    if (goal.goalAmount === null) {
      throw badRequest("Set a goal before pasting a figure", "income_goal_unset");
    }
    if (req.currentAmount === null) return this.clearFigure();
    const sourceLabel = req.sourceLabel?.trim() || goal.sourceLabel || "Manual entry";
    return this.save({
      ...goal,
      currentAmount: req.currentAmount,
      sourceKind: "manual",
      sourceLabel,
      updatedAt: new Date(this.now()).toISOString(),
    });
  }

  /** Forget the pasted figure: progress goes back to unknown (missing), never to zero. */
  clearFigure(): IncomeGoalProgress {
    const goal = this.deps.settings.get().incomeGoal;
    return this.save({ ...goal, currentAmount: null, sourceLabel: null, updatedAt: null });
  }

  /** Forget the goal and its figure. */
  clearGoal(): IncomeGoalProgress {
    const goal = this.deps.settings.get().incomeGoal;
    return this.save({
      ...goal,
      goalAmount: null,
      currency: null,
      currentAmount: null,
      sourceLabel: null,
      updatedAt: null,
    });
  }

  private save(next: IncomeGoal): IncomeGoalProgress {
    const settings = this.deps.settings.update({ incomeGoal: next });
    this.deps.publish(settings);
    return incomeGoalProgress(settings.incomeGoal, this.now());
  }
}
