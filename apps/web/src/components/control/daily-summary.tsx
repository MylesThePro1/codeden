import type { DailyControlProject, GitHubIssueRef, GitHubPrRef } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useClient } from "@/lib/api";

/**
 * The Control page's daily summary (#33): today across every project in plain words. One
 * card per project with work to show; quiet projects are left out entirely, and every
 * section on a card shown says so plainly when it is empty. Lists are kept short; anything
 * past the short list is one click away in the inbox or the project.
 */
const SHOWN_MAX = 8;

export function DailySummary() {
  const client = useClient();
  const query = useQuery({
    queryKey: ["control", "daily-summary"],
    queryFn: () => client.dailyControlSummary(),
  });
  return (
    <section aria-label="Today across your projects" className="space-y-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold tracking-tight">Today</h2>
        {query.data && (
          <span className="text-2xs text-muted-foreground">
            {query.data.day} · what went live, what is stuck, and what needs an answer
          </span>
        )}
      </div>
      {query.isPending && (
        <p role="status" className="text-xs text-muted-foreground">
          Loading today&apos;s summary…
        </p>
      )}
      {query.isError && (
        <p role="alert" className="text-xs text-destructive">
          Today&apos;s summary could not be loaded. {query.error.message}
        </p>
      )}
      {query.data?.projects.length === 0 && (
        <p className="rounded-xl border border-border bg-card/40 px-3 py-2 text-xs text-muted-foreground">
          Nothing went live today. Nothing is stuck. Nothing needs an answer.
        </p>
      )}
      {query.data && query.data.projects.length > 0 && (
        <div className="grid items-start gap-3 xl:grid-cols-2 2xl:grid-cols-3">
          {query.data.projects.map((project) => (
            <ProjectCard key={project.projectId} project={project} />
          ))}
        </div>
      )}
    </section>
  );
}

function ProjectCard({ project }: { project: DailyControlProject }) {
  return (
    <article className="rounded-xl border border-border bg-card/40">
      <h3 className="border-b border-border/60 px-3 py-2">
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.projectId }}
          className="text-xs font-semibold hover:underline"
        >
          {project.projectName}
        </Link>
      </h3>
      <div className="space-y-3 p-3">
        <Section title="Went live" count={project.counts.wentLive} empty="Nothing went live today">
          <ul className="space-y-1.5">
            {project.wentLive.slice(0, SHOWN_MAX).map((item, i) => (
              <li
                key={`${item.factoryItemId ?? item.sessionId ?? item.pr?.number ?? i}`}
                className="text-xs"
              >
                <ItemLink
                  projectId={project.projectId}
                  factoryItemId={item.factoryItemId}
                  sessionId={item.sessionId}
                >
                  {item.title}
                </ItemLink>
                <span className="text-2xs text-muted-foreground">
                  {" "}
                  · {item.source === "factory" ? "Factory" : "Session"}
                  {item.reverted ? " · reverted" : ""}
                </span>{" "}
                <RefLinks pr={item.pr} issue={item.issue} />
              </li>
            ))}
          </ul>
          <MoreLink
            hidden={project.wentLive.length <= SHOWN_MAX}
            extra={project.wentLive.length - SHOWN_MAX}
            to="/projects/$projectId"
            params={{ projectId: project.projectId }}
          />
        </Section>
        <Section title="Stuck" count={project.counts.stuck} empty="Nothing is stuck">
          <ul className="space-y-1.5">
            {project.stuck.slice(0, SHOWN_MAX).map((item, i) => (
              <li
                key={`${item.factoryItemId ?? item.sessionId ?? item.inboxItemId ?? i}`}
                className="text-xs"
              >
                <ItemLink
                  projectId={project.projectId}
                  factoryItemId={item.factoryItemId}
                  sessionId={item.sessionId}
                >
                  {item.title}
                </ItemLink>{" "}
                <RefLinks pr={item.pr} issue={item.issue} />
                <span className="block text-2xs text-muted-foreground">{item.reason}</span>
              </li>
            ))}
          </ul>
          <MoreLink
            hidden={project.stuck.length <= SHOWN_MAX}
            extra={project.stuck.length - SHOWN_MAX}
            to="/projects/$projectId"
            params={{ projectId: project.projectId }}
          />
        </Section>
        <Section
          title="Needs an answer"
          count={project.counts.needsAnswer}
          empty="Nothing needs an answer"
        >
          <ul className="space-y-1.5">
            {project.needsAnswer.slice(0, SHOWN_MAX).map((item) => (
              <li key={item.inboxItemId} className="text-xs">
                <Link
                  to="/inbox"
                  search={{ item: item.inboxItemId }}
                  className="font-medium text-primary underline-offset-2 hover:underline"
                >
                  {item.title}
                </Link>{" "}
                <RefLinks pr={item.pr} issue={item.issue} />
              </li>
            ))}
          </ul>
          <MoreLink
            hidden={project.needsAnswer.length <= SHOWN_MAX}
            extra={project.needsAnswer.length - SHOWN_MAX}
            to="/inbox"
            search={{}}
          />
        </Section>
      </div>
    </article>
  );
}

function Section({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
}) {
  return (
    <div>
      <h4 className="mb-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h4>
      {count === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : children}
    </div>
  );
}

function ItemLink({
  projectId,
  factoryItemId,
  sessionId,
  children,
}: {
  projectId: string;
  factoryItemId: string | null;
  sessionId: string | null;
  children: ReactNode;
}) {
  const className = "font-medium text-primary underline-offset-2 hover:underline";
  if (factoryItemId) {
    return (
      <Link
        to="/projects/$projectId/factory/$itemId"
        params={{ projectId, itemId: factoryItemId }}
        className={className}
      >
        {children}
      </Link>
    );
  }
  if (sessionId) {
    return (
      <Link to="/sessions/$sessionId" params={{ sessionId }} className={className}>
        {children}
      </Link>
    );
  }
  return <span className="font-medium">{children}</span>;
}

function RefLinks({ pr, issue }: { pr: GitHubPrRef | null; issue: GitHubIssueRef | null }) {
  const className = "text-2xs font-medium text-primary underline-offset-2 hover:underline";
  return (
    <>
      {pr && (
        <a href={pr.url} target="_blank" rel="noreferrer" className={className}>
          PR #{pr.number}
        </a>
      )}
      {pr && issue ? " " : null}
      {issue && (
        <a href={issue.url} target="_blank" rel="noreferrer" className={className}>
          Issue #{issue.number}
        </a>
      )}
    </>
  );
}

function MoreLink({
  hidden,
  extra,
  to,
  params,
  search,
}: {
  hidden: boolean;
  extra: number;
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
}) {
  if (hidden) return null;
  const className =
    "mt-1 inline-block text-2xs font-medium text-primary underline-offset-2 hover:underline";
  if (to === "/inbox") {
    return (
      <Link to="/inbox" search={search ?? {}} className={className}>
        +{extra} more in the inbox
      </Link>
    );
  }
  return (
    <Link to="/projects/$projectId" params={params as { projectId: string }} className={className}>
      +{extra} more in the project
    </Link>
  );
}
