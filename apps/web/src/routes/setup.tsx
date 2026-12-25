import type { HomeView, Snapshot } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Check, Loader2, Mic, Volume2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { saveDen } from "@/components/den/welcome/save";
import { FirstView } from "@/components/on-demand";
import { GpuSummary } from "@/components/settings/sections-hardware";
import { useSettings } from "@/components/settings/settings-ui";
import { ProjectSourcePicker } from "@/components/setup/add-project-dialog";
import { SetupChecklist, useSetupStatus } from "@/components/setup/checklist";
import { useClaudeSdkStatus, useInstallClaudeSdk } from "@/components/setup/claude-support";
import { LocalWhisperCard } from "@/components/setup/local-whisper-card";
import { NotificationsRow } from "@/components/setup/notifications-row";
import { Logo } from "@/components/shell/logo";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClient } from "@/lib/api";
import { snapshotKey, useSnapshotData } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { stt, tts } from "@/lib/voice/engines";

const STEPS = ["Your agents", "Voice and notifications", "First project", "First view"];
const PROJECT = 2;
const VIEW = 3;

function Extras() {
  const { settings, update } = useSettings();
  const readAloudId = useId();
  const row = "flex items-center gap-3 px-4 py-3.5";
  const browserStt = stt.supported;
  return (
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
      <div className={row}>
        <Mic className="size-4 text-muted-foreground" />
        <div className="flex-1">
          <div className="text-[13.5px] font-medium">Dictation</div>
          <div className="text-2xs text-muted-foreground">
            {browserStt
              ? "Your browser supports speech to text. Press Ctrl Shift M in the composer."
              : "This browser has no speech recognition. Use local Whisper below, or a cloud engine in Settings."}
          </div>
        </div>
        <span className={cn("text-2xs", browserStt ? "text-status-done" : "text-muted-foreground")}>
          {browserStt ? "Available" : "Unavailable"}
        </span>
      </div>
      <LocalWhisperCard recommended={!browserStt} />
      <GpuSummary />
      <div className={row}>
        <Volume2 className="size-4 text-muted-foreground" />
        <div className="flex-1">
          <div id={`${readAloudId}-label`} className="text-[13.5px] font-medium">
            Read final messages aloud
          </div>
          <div id={`${readAloudId}-hint`} className="text-2xs text-muted-foreground">
            When a turn completes and you're in another tab.
          </div>
        </div>
        <Button
          size="xs"
          variant="ghost"
          disabled={!tts.supported}
          onClick={() => tts.speak("Hi! I'll read agent summaries like this.")}
        >
          Test
        </Button>
        <Switch
          aria-labelledby={`${readAloudId}-label`}
          aria-describedby={`${readAloudId}-hint`}
          checked={settings.voice.readAloud.enabled}
          onCheckedChange={(enabled) => update({ voice: { readAloud: { enabled } } })}
        />
      </div>
      <NotificationsRow />
    </div>
  );
}

/** First-run setup (§14): from `npx codeden` to a first session in under a minute. */
export function SetupPage() {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const status = useSetupStatus();
  const ready = status.data?.ready ?? false;
  // Claude Code support installs when the user continues with Claude Code detected (§14).
  const claudeInstalled = status.data?.checks.some((c) => c.id === "claude" && c.installed);
  const sdk = useClaudeSdkStatus(claudeInstalled === true).data;
  const installSdk = useInstallClaudeSdk();
  const [waitingForSdk, setWaitingForSdk] = useState(false);
  useEffect(() => {
    if (!waitingForSdk || sdk?.state === "installing") return;
    setWaitingForSdk(false);
    if (sdk?.state === "ready") setStep(1);
  }, [waitingForSdk, sdk?.state]);
  const next = async () => {
    if (
      step === 0 &&
      claudeInstalled &&
      (sdk?.state === "missing" || sdk?.state === "installing")
    ) {
      const started = sdk.state === "missing" ? await installSdk() : sdk;
      if (started?.state === "ready") setStep(1);
      else if (started?.state === "installing") setWaitingForSdk(true);
      return;
    }
    setStep(step + 1);
  };
  const [projectId, setProjectId] = useState<string | null>(null);
  /** Setup is done as soon as nothing is left that it needs; the last step only asks for a taste. */
  const complete = async () => {
    const completedAt = new Date().toISOString();
    // Mirror it right away so "/" doesn't bounce back here while the server catches up.
    queryClient.setQueryData<Snapshot>(snapshotKey, (s) =>
      s ? { ...s, settings: { ...s.settings, setup: { completed: true, completedAt } } } : s,
    );
    try {
      await client.completeSetup();
      // `/setup/complete` saves without a live event; the settings PATCH broadcasts
      // `settings.updated`, so every open tab (and a later snapshot) agrees.
      const settings = await client.updateSettings({ setup: { completed: true, completedAt } });
      queryClient.setQueryData<Snapshot>(snapshotKey, (s) => (s ? { ...s, settings } : s));
    } catch (error) {
      toast.error("Setup wasn't saved", {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const toView = (created: string | null) => {
    setProjectId(created ?? projectId);
    setStep(VIEW);
    void complete();
  };
  // A first project leads straight into its first session: the New session view (§14).
  const openApp = () =>
    void navigate(
      projectId ? { to: "/projects/$projectId/new", params: { projectId } } : { to: "/" },
    );
  const skip = () => {
    if (step < VIEW) void complete();
    openApp();
  };
  const choose = (home: HomeView) => {
    // Whoever chose has been asked: Home doesn't invite them to the Den later.
    const den = { home, invitedAt: new Date().toISOString() };
    saveDen(client, queryClient, den).catch((error: Error) => {
      toast.error("Your choice wasn't saved", { description: error.message });
    });
    // Setup is over: going back must not lead into it again.
    if (home === "den") void navigate({ to: "/den", replace: true });
    else openApp();
  };

  const providers = useSnapshotData((s) => s.runner.providers, []);
  const agents = providers.filter((p) =>
    status.data?.checks.some((c) => c.id === p.id && c.state === "ok"),
  ).length;
  const intro = [
    !status.data
      ? "Looking for the coding agents on this computer."
      : agents > 0
        ? `${agents === 1 ? "One coding agent is" : `${agents} coding agents are`} ready to use. Nothing to type.`
        : "Sign in to one coding agent and you're ready.",
    "Optional extras. You can change all of these later in Settings.",
    "Pick a folder with your code, or clone a repository.",
    "Two views of the same work. Pick the one that opens first.",
  ][step];

  return (
    <div className="flex h-dvh flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin [scrollbar-gutter:stable_both-edges]">
        <div
          className={cn(
            "mx-auto w-full px-6 pt-12 pb-10",
            // A short window keeps its room for the two pictures and the buttons under them.
            step === VIEW ? "max-w-5xl [@media(max-height:44rem)]:pt-5" : "max-w-2xl",
          )}
        >
          <div
            className={cn(
              "mb-8 flex flex-col items-center text-center",
              step === VIEW && "[@media(max-height:44rem)]:mb-4",
            )}
          >
            <Logo
              className={cn("mb-4 size-12", step === VIEW && "[@media(max-height:44rem)]:hidden")}
            />
            <h1 className="text-2xl font-semibold tracking-tight">
              {step === VIEW ? "How would you like to work?" : "Welcome to CodeDen"}
            </h1>
            <p className="mt-1.5 max-w-md text-sm text-muted-foreground">{intro}</p>
          </div>

          <ol
            className={cn(
              "mb-8 flex items-center justify-center gap-1 sm:gap-2",
              step === VIEW && "[@media(max-height:44rem)]:mb-4",
            )}
          >
            {STEPS.map((label, i) => (
              <li key={label} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => i <= step && setStep(i)}
                  className={cn(
                    "flex items-center gap-2 rounded-full py-1 pr-3 pl-1 text-xs transition-colors",
                    i === step ? "bg-accent text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-5 items-center justify-center rounded-full text-3xs font-semibold",
                      i < step
                        ? "bg-status-done/15 text-status-done"
                        : i === step
                          ? "bg-primary text-primary-foreground"
                          : "border border-border",
                    )}
                  >
                    {i < step ? <Check className="size-3" strokeWidth={3} /> : i + 1}
                  </span>
                  <span className={cn(i !== step && "max-sm:sr-only")}>{label}</span>
                </button>
                {i < STEPS.length - 1 && <span className="h-px w-6 bg-border" />}
              </li>
            ))}
          </ol>

          {step === 0 && <SetupChecklist />}
          {step === 1 && <Extras />}
          {step === PROJECT && <ProjectSourcePicker submitLabel="Add project" onCreated={toView} />}
          {step === VIEW && <FirstView onChoose={choose} />}
        </div>
      </div>
      {/* Always in reach: the checklist is longer than a laptop screen. */}
      <div className="shrink-0 border-t border-border bg-background">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between px-6 py-3">
          <Button variant="ghost" className="-ml-2.5 text-muted-foreground" onClick={skip}>
            {step === VIEW ? "Decide later" : "Skip setup"}
          </Button>
          {step < PROJECT ? (
            <Button disabled={(step === 0 && !ready) || waitingForSdk} onClick={() => void next()}>
              {waitingForSdk
                ? "Installing Claude Code support…"
                : step === 0 && claudeInstalled && sdk?.state === "failed"
                  ? "Continue anyway"
                  : step === 1 || ready
                    ? "Continue"
                    : "Waiting for an agent…"}{" "}
              {waitingForSdk ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            </Button>
          ) : step === PROJECT ? (
            <Button variant="outline" onClick={() => toView(null)}>
              {projectId ? "Continue" : "I'll add a project later"}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
