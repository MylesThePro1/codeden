import { Send } from "lucide-react";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/** The Control page: one instruction split across projects, sent and tracked in one place. */
export function ControlPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader icon={<Send />} title="Control" meta="Send once across projects" />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <SendOncePanel />
      </div>
    </div>
  );
}
