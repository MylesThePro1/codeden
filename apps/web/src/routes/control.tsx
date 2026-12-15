import { Send } from "lucide-react";
import { IncomeGoalPanel } from "@/components/orchestration/income-goal";
import { SendOncePanel } from "@/components/orchestration/send-once";
import { PageHeader } from "./page-header";

/** The Control page: the owner's income goal, and one instruction split across projects. */
export function ControlPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader icon={<Send />} title="Control" meta="Income goal · Send once across projects" />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
          <IncomeGoalPanel />
        </div>
        <SendOncePanel />
      </div>
    </div>
  );
}
