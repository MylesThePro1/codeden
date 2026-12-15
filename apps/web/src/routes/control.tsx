import { Send } from "lucide-react";
import { ProjectGroupsPanel } from "@/components/orchestration/project-groups";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/** The Control page: project groups together, and one instruction split across projects. */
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
      </div>
    </div>
  );
}
