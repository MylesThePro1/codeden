import { Send } from "lucide-react";
import { ModelScoresPanel } from "@/components/orchestration/model-scores-panel";
import { ProjectGroupsPanel } from "@/components/orchestration/project-groups";
import { ProofPanel } from "@/components/orchestration/proof";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/** The Control page: project groups together, one instruction split across projects and
 * tracked in one place, with model scores and the proof of finished work below them. */
export function ControlPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        icon={<Send />}
        title="Control"
        meta="Project groups · Send once across projects"
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <ProjectGroupsPanel />
        <SendOncePanel />
        <ModelScoresPanel />
        <ProofPanel />
      </div>
    </div>
  );
}
