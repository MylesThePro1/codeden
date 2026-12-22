import { z } from "zod";
import { Id, Timestamp } from "./common";
import { GithubAuthorAssociation } from "./github";

/**
 * The issue-tracker seam (#180, mirroring upstream leonvanzyl/codeden#720): a project's
 * issues can live outside GitHub. Callers read a tracker's capability flags instead of
 * branching on the tracker kind; GitHub and Azure DevOps have adapters.
 *
 * Phase 1 keeps the numeric issue id the GitHub projection and factory store already use.
 * `key` is carried beside it so call sites can start reading it; Phase 2 (the
 * `tracker_issues` migration) makes the key the identity.
 */

// ---------------------------------------------------------------- capabilities

/**
 * What a tracker adapter supports. The UI, factory and PM read these flags and never the
 * tracker kind. An adapter reports a flag true only when it implements the matching
 * behaviour, so a caller can rely on it.
 */
export const TrackerCapabilities = z.object({
  /** Issues carry labels, and CodeDen can add and remove them. */
  labels: z.boolean(),
  /** Issues carry comments, and CodeDen can post one. */
  comments: z.boolean(),
  /** A closed issue says why it closed (completed, not planned, duplicate). */
  stateReasons: z.boolean(),
  /** The tracker says how an author relates to the project (owner, member, ...). */
  authorAssociation: z.boolean(),
  /** Issues nest under a parent issue. */
  hierarchy: z.boolean(),
  /** Issues have phases (an ordered plan the project manager reads). */
  phases: z.boolean(),
  /** Issues can depend on, or block, each other. */
  dependencies: z.boolean(),
  /** Issues carry checklists whose items can be ticked. */
  checklists: z.boolean(),
  /** Issues carry a priority. */
  priority: z.boolean(),
  /** A pull request body can close an issue with the tracker's own closing keyword. */
  nativePrLinking: z.boolean(),
});
export type TrackerCapabilities = z.infer<typeof TrackerCapabilities>;

/** A capability set with everything off: what to start from when an adapter adds its own. */
export function noTrackerCapabilities(): TrackerCapabilities {
  return {
    labels: false,
    comments: false,
    stateReasons: false,
    authorAssociation: false,
    hierarchy: false,
    phases: false,
    dependencies: false,
    checklists: false,
    priority: false,
    nativePrLinking: false,
  };
}

// ---------------------------------------------------------------- issue shapes

/** Why a closed issue was closed, in the vocabulary we model: GitHub's `state_reason`. */
export const TrackerIssueStateReason = z.enum(["completed", "not_planned", "duplicate"]);
export type TrackerIssueStateReason = z.infer<typeof TrackerIssueStateReason>;

/** What CodeDen asks a tracker to do with an issue's status. */
export const TrackerIssueStatus = z.enum(["started", "completed", "canceled"]);
export type TrackerIssueStatus = z.infer<typeof TrackerIssueStatus>;

/**
 * A tracker-neutral issue reference: `#12` on GitHub, `PROJ-12` elsewhere.
 * `number` is filled where the tracker numbers issues and null otherwise.
 */
export const TrackerIssueRef = z.object({
  /** The tracker's own key, unique in the project's tracker. */
  key: z.string().min(1),
  /** The numeric part of the key, where the tracker numbers issues; null otherwise. */
  number: z.int().positive().nullable(),
  url: z.url(),
  title: z.string(),
});
export type TrackerIssueRef = z.infer<typeof TrackerIssueRef>;

/** One issue as the tracker lists it, with the fields every tracker adapter can fill. */
export const TrackerIssue = z.object({
  projectId: Id,
  /** The tracker kind holding it (`github`); the UI reads capabilities, never this. */
  tracker: z.string().min(1),
  /** The tracker's own id for the issue (not its number), where the tracker has one. */
  externalId: z.string().nullable(),
  key: z.string().min(1),
  number: z.int().positive().nullable(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  url: z.url(),
  labels: z.array(z.string()),
  author: z.string().nullable(),
  body: z.string().nullable(),
  comments: z.int().nonnegative(),
  createdAt: Timestamp.nullable(),
  updatedAt: Timestamp,
  closedAt: Timestamp.nullable(),
  stateReason: TrackerIssueStateReason.nullable(),
  /** CodeDen sessions working on this issue. */
  sessionIds: z.array(Id).default([]),
});
export type TrackerIssue = z.infer<typeof TrackerIssue>;

/** A comment on an issue, as the tracker lists it. */
export const TrackerIssueComment = z.object({
  id: z.int(),
  author: z.string().nullable(),
  body: z.string(),
  createdAt: Timestamp,
  url: z.url(),
});
export type TrackerIssueComment = z.infer<typeof TrackerIssueComment>;

/** An issue with its latest comments (up to 20, oldest first), for triage and briefs. */
export const TrackerIssueDetails = TrackerIssue.extend({
  recentComments: z.array(TrackerIssueComment),
});
export type TrackerIssueDetails = z.infer<typeof TrackerIssueDetails>;

/**
 * Who wrote an issue, a comment or a review, and how they relate to the project. The
 * association uses GitHub's vocabulary where the tracker has one; adapters that can't say
 * leave it null (the `authorAssociation` capability is off).
 */
export const TrackerAuthor = z.object({
  login: z.string().nullable(),
  association: GithubAuthorAssociation.nullable(),
});
export type TrackerAuthor = z.infer<typeof TrackerAuthor>;

// ---------------------------------------------------------------- the port

/**
 * One project's issue tracker. The registry hands out a project-bound adapter; a caller
 * reads `capabilities()` and only calls what it supports (optional methods are listed with
 * the capability they need). Implementations live in the server's `tracker` service.
 */
export interface IssueTracker {
  /** The project whose issues this tracker holds. */
  readonly projectId: string;
  /** What this tracker supports; read it instead of the tracker kind. */
  capabilities(): TrackerCapabilities;
  /** The login CodeDen writes as on this tracker (always trusted); null when unknown. */
  viewerLogin(): Promise<string | null>;
  /** An issue's author and their association with the project. */
  issueAuthor(number: number): Promise<TrackerAuthor>;
  /** Everyone who commented on an issue or a pull request, one entry per comment. */
  commenters(number: number, opts: { pr: boolean }): Promise<TrackerAuthor[]>;
  /** Issues from the tracker, filtered. */
  listIssues(opts?: {
    state?: "open" | "closed" | "all";
    labels?: string[];
    limit?: number;
  }): Promise<TrackerIssue[]>;
  /** One issue, fresh from the tracker, with its latest comments. */
  getIssue(number: number): Promise<TrackerIssueDetails>;
  createIssue(req: { title: string; body: string; labels: string[] }): Promise<TrackerIssueRef>;
  comment(number: number, body: string): Promise<{ id: string; url: string }>;
  /** Add and remove labels in one call (`labels`). */
  setLabels(number: number, change: { add: string[]; remove: string[] }): Promise<void>;
  /**
   * Move an issue's status: `started` opens (or reopens) it, `completed` and `canceled`
   * close it with the matching state reason (`stateReasons`).
   */
  setStatus(number: number, status: TrackerIssueStatus): Promise<void>;
  /** The URL of an issue reference a call site already holds. */
  issueUrl(ref: Pick<TrackerIssueRef, "url">): string;
  /** The words a pull request body uses to close this issue (`Fixes #12`, `Fixes PROJ-12`). */
  closingKeywordFor(number: number): string;
  /** Issue numbers named by closing keywords in a pull request body. */
  parseClosingRefs(body: string): number[];

  // Capability-gated operations: an adapter implements one only when its tracker can do
  // it. An optional method may still be absent with the related flag on: GitHub closes
  // issues from pull request bodies but has no separate link call.
  /** The issue's phases, in order (`phases`). */
  listPhases?(): Promise<Array<{ key: string; title: string; state: "open" | "closed" }>>;
  /** Tick or untick one checklist item (`checklists`). */
  setChecklistItem?(number: number, item: string, done: boolean): Promise<void>;
  /** Link a pull request to an issue, where the tracker has a call for it. */
  link?(number: number, pr: { number: number; url: string }): Promise<void>;
}

/**
 * Resolves a project to its tracker adapter, or null when its issues live nowhere CodeDen
 * can reach (a local-only project, or a tracker kind no adapter covers). Callers skip issue
 * work for that project; nothing throws.
 */
export interface TrackerRegistry {
  /**
   * The project's tracker, or null when it has none. Async because a forge is found from the
   * folder's git remote, which is a process call (the registry caches what it resolved).
   */
  forProject(project: { id: string }): Promise<IssueTracker | null>;
  forProjectId(projectId: string): Promise<IssueTracker | null>;
}
