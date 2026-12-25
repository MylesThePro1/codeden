import { useNavigate } from "@tanstack/react-router";
import { FolderX } from "lucide-react";
import { useEffect } from "react";
import { EmptyState } from "@/components/common/bits";
import { ProjectTypeSuggestionCard } from "@/components/composer/project-type-suggestion";
import { NewSessionHeader } from "@/components/project/new-session-header";
import { ProjectPicker } from "@/components/project/project-picker";
import { StartSession } from "@/components/project/start-session";
import { Skeleton } from "@/components/ui/skeleton";
import { moveNewSessionDraft } from "@/lib/move-draft";
import { useProject, useSnapshot } from "@/lib/queries";
import { useComposerStore } from "@/stores/composer";
import { getNewSessionDraft, useNewSessionStore } from "@/stores/new-session";

/**
 * New session (§13): a draft that looks and works like a session, with the session composer
 * (pickers, attachments, `@` and `/`, the send keys). Nothing exists until the first send starts
 * the session; the draft (text, options, work key) is kept in the browser until then.
 */
export function NewSessionPage({ projectId }: { projectId: string }) {
  const loaded = useSnapshot().data !== undefined;
  const project = useProject(projectId);
<<<<<<< HEAD
  // Providers turned off in Settings → Providers are never the default.
  const runnerProviders = useEnabledProviders(useSnapshotData((s) => s.runner.providers, []));
  // The project's own model lists, so its default and its config's models resolve (#643).
  const { providers } = useProjectProviders(projectId, runnerProviders);
  const defaultAutonomy = useSnapshotData<AutonomyLevel>(
    (s) => s.settings.autonomy.default,
    "auto",
  );
  // Settings → Providers → Agent sessions: provider, model and effort.
  const agent = useSnapshotData((s) => s.settings.providers.agent, null);
  const draft = useNewSessionStore((s) => getNewSessionDraft(s, projectId));
  const { setChoice, setWorkKey } = useNewSessionStore.getState();
  const resolved = useMemo(
    () =>
      resolveDraftChoice(draft.choice, {
        providers,
        project,
        agent,
        defaultAutonomy,
      }),
    [draft.choice, providers, project, agent, defaultAutonomy],
  );
  const policy = useSnapshotData((s) => s.settings.worktrees, null);
  const canSubscribe =
    policy?.boxDeviceLogin &&
    resolved.provider?.capabilities.boxLogin === "device" &&
    (policy.remoteOnly === "off" ? project?.execution.backend : policy.remoteOnly) ===
      "upstash-box";
  const [subscription, setSubscription] = useState(false);
  const start = useStartDraft(projectId, resolved, draft.workKey, !!canSubscribe && subscription);
  const { checks, problems, suggestion } = useProjectChecks(projectId);
||||||| edf40d528
  // Providers turned off in Settings → Providers are never the default.
  const runnerProviders = useEnabledProviders(useSnapshotData((s) => s.runner.providers, []));
  // The project's own model lists, so its default and its config's models resolve (#643).
  const { providers } = useProjectProviders(projectId, runnerProviders);
  const defaultAutonomy = useSnapshotData<AutonomyLevel>(
    (s) => s.settings.autonomy.default,
    "auto",
  );
  // Settings → Providers → Agent sessions: provider, model and effort.
  const agent = useSnapshotData((s) => s.settings.providers.agent, null);
  const draft = useNewSessionStore((s) => getNewSessionDraft(s, projectId));
  const { setChoice, setWorkKey } = useNewSessionStore.getState();
  const resolved = useMemo(
    () =>
      resolveDraftChoice(draft.choice, {
        providers,
        project,
        agent,
        defaultAutonomy,
      }),
    [draft.choice, providers, project, agent, defaultAutonomy],
  );
  const policy = useSnapshotData((s) => s.settings.worktrees, null);
  const canSubscribe =
    policy?.boxDeviceLogin &&
    resolved.provider?.capabilities.boxLogin === "device" &&
    (policy.remoteOnly === "off" ? project?.execution.backend : policy.remoteOnly) ===
      "upstash-box";
  const [subscription, setSubscription] = useState(false);
  const start = useStartDraft(projectId, resolved, draft.workKey, !!canSubscribe && subscription);
  const { checks, problems } = useProjectChecks(projectId);
=======
  const navigate = useNavigate();
  const workKey = useNewSessionStore((s) => getNewSessionDraft(s, projectId).workKey);
  const { setWorkKey } = useNewSessionStore.getState();
>>>>>>> upstream/main

  // Open ready to type, like a session.
  useEffect(() => useComposerStore.getState().focus(), []);

  // Nothing until the snapshot has loaded, so a cold start never flashes "not found".
  if (!loaded) return <Skeleton className="mx-auto my-auto h-40 w-4/5 max-w-xl rounded-2xl" />;
  if (!project) {
    return (
      <EmptyState icon={<FolderX />} title="Project not found" className="flex-1">
        It may have been archived.
      </EmptyState>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="new-session">
      <NewSessionHeader
        project={project}
        workKey={workKey}
        onWorkKey={(key) => setWorkKey(projectId, key)}
      />
      <div className="workspace-enter flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
        <div className="my-auto flex shrink-0 flex-col pt-8 pb-[12vh]">
          <div className="mb-6 flex flex-col items-center gap-1.5 px-4 text-center">
            <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
              What should we work on?
            </h2>
            <p className="flex max-w-full items-center gap-0.5 text-[15px] text-muted-foreground">
              in
              <ProjectPicker
                project={project}
                onPick={(id) => {
                  moveNewSessionDraft(projectId, id);
                  void navigate({ to: "/projects/$projectId/new", params: { projectId: id } });
                }}
              />
            </p>
          </div>
<<<<<<< HEAD
          {start.conflict && (
            <div className="mx-auto w-full max-w-(--thread-width) px-3 pb-2 sm:px-6">
              <ConflictCard
                conflict={start.conflict}
                decideWith={start.decide}
                onResolved={start.onConflictResolved}
                startBlocked={start.startBlocked}
                replace
              />
            </div>
          )}
          {problems.length > 0 && (
            <div className="mx-auto w-full max-w-(--thread-width) px-3 pb-2 sm:px-6">
              <ProjectConfigProblems problems={problems} />
            </div>
          )}
          {suggestion && (
            <div className="mx-auto w-full max-w-(--thread-width) px-3 pb-2 sm:px-6">
              <ProjectTypeSuggestionCard
                key={projectId}
                projectId={projectId}
                suggestion={suggestion}
              />
            </div>
          )}
          {canSubscribe && (
            <label className="mx-auto flex w-full max-w-(--thread-width) items-start gap-2 px-3 pb-2 text-xs sm:px-6">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={subscription}
                onChange={(e) => setSubscription(e.target.checked)}
              />
              <span>
                <strong>Use my subscription</strong>
                <span className="block text-muted-foreground">
                  {subscription
                    ? "Sign in on the Box. This task will never fall back to API billing."
                    : "Server credentials may incur API charges. Without a key, CodeDen asks you to sign in."}{" "}
                  Box charges are separate.
                </span>
              </span>
            </label>
          )}
          <Composer
            draftKey={newSessionDraftKey(projectId)}
            source={{ kind: "project", projectId, provider: resolved.provider?.id ?? null }}
            placeholder="Describe the task — @ to mention files, / for commands and skills"
            options={
              <DraftOptions
                // The runner's lists: the picker swaps in the project's own itself.
                providers={runnerProviders}
                choice={draft.choice}
                resolved={resolved}
                checks={checks}
                projectId={projectId}
                projectPath={project.path}
                onChange={(choice) => setChoice(projectId, choice)}
              />
            }
            sending={start.sending}
            onSend={(input) => start.send(input)}
          />
||||||| edf40d528
          {start.conflict && (
            <div className="mx-auto w-full max-w-[46rem] px-3 pb-2 sm:px-6">
              <ConflictCard
                conflict={start.conflict}
                decideWith={start.decide}
                onResolved={start.onConflictResolved}
                startBlocked={start.startBlocked}
                replace
              />
            </div>
          )}
          {problems.length > 0 && (
            <div className="mx-auto w-full max-w-[46rem] px-3 pb-2 sm:px-6">
              <ProjectConfigProblems problems={problems} />
            </div>
          )}
          {canSubscribe && (
            <label className="mx-auto flex w-full max-w-[46rem] items-start gap-2 px-3 pb-2 text-xs sm:px-6">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={subscription}
                onChange={(e) => setSubscription(e.target.checked)}
              />
              <span>
                <strong>Use my subscription</strong>
                <span className="block text-muted-foreground">
                  {subscription
                    ? "Sign in on the Box. This task will never fall back to API billing."
                    : "Server credentials may incur API charges. Without a key, CodeDen asks you to sign in."}{" "}
                  Box charges are separate.
                </span>
              </span>
            </label>
          )}
          <Composer
            draftKey={newSessionDraftKey(projectId)}
            source={{ kind: "project", projectId, provider: resolved.provider?.id ?? null }}
            placeholder="Describe the task — @ to mention files, / for commands and skills"
            options={
              <DraftOptions
                // The runner's lists: the picker swaps in the project's own itself.
                providers={runnerProviders}
                choice={draft.choice}
                resolved={resolved}
                checks={checks}
                projectId={projectId}
                projectPath={project.path}
                onChange={(choice) => setChoice(projectId, choice)}
              />
            }
            sending={start.sending}
            onSend={(input) => start.send(input)}
          />
=======
          <StartSession project={project} />
>>>>>>> upstream/main
        </div>
      </div>
    </div>
  );
}
