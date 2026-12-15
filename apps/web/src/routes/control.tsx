import { Send } from "lucide-react";
import { DailySummary } from "@/components/control/daily-summary";
import { ModelScoresPanel } from "@/components/orchestration/model-scores-panel";
import { ProofPanel } from "@/components/orchestration/proof";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/**
 * The Control page (#18): today's summary across every project in plain words (#33), then
 * one instruction split across projects, sent and tracked in one place, with model scores
 * and the proof of finished work below it.
 */
export function ControlPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        icon={<Send />}
        title="Control"
        meta="Today across your projects, and send once"
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <DailySummary />
        <SendOncePanel />
        <ModelScoresPanel />
        <ProofPanel />
      </div>
    </div>
  );
}
