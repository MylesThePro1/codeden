import { Send } from "lucide-react";
import { DailySummary } from "@/components/control/daily-summary";
import { DecisionsPanel } from "@/components/control/decisions-panel";
import { FactoryFloor } from "@/components/control/factory-floor";
import { IncomeGoalPanel } from "@/components/orchestration/income-goal";
import { ModelScoresPanel } from "@/components/orchestration/model-scores-panel";
import { ProjectGroupsPanel } from "@/components/orchestration/project-groups";
import { ProofPanel } from "@/components/orchestration/proof";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/**
 * The Control page (#18): today's summary across every project in plain words (#33), every
 * factory on one floor (upstream #573), the owner's income goal, decisions followed by every
 * session (#216), project groups together (#34), one instruction split across projects and
 * tracked in one place, with model scores and the proof of finished work below them.
 */
export function ControlPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        icon={<Send />}
        title="Control"
        meta="Today across your projects · Factories · Income goal · Project groups · Send once · Proof · Model scores"
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <DailySummary />
        <FactoryFloor />
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
          <IncomeGoalPanel />
          <DecisionsPanel />
        </div>
        <ProjectGroupsPanel />
        <SendOncePanel />
        <ModelScoresPanel />
        <ProofPanel />
      </div>
    </div>
  );
}
