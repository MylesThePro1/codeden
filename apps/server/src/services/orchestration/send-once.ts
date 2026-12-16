import { randomUUID } from "node:crypto";
import type {
  SendOnceBatch,
  SendOnceBatchesResponse,
  SendOncePart,
  SendOncePartStatus,
  SendOncePreview,
  SendOncePreviewPart,
  SendOnceResult,
  SendOnceResultItem,
  SendOnceUnassigned,
  Session,
  StartSessionRequest,
  StartSessionResponse,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { projectGroups, sendOnceBatches } from "../../db/schema-orchestration";
import type { EventStore } from "../../events/store";
import { badRequest, errorMessage, notFound } from "../errors";
import type { ProjectService } from "../projects/project-service";
import type { SessionRepo } from "../sessions/repo";
import type { SessionService } from "../sessions/session-service";

export interface SendOnceDeps {
  db: Db;
  store: EventStore;
  projects: ProjectService;
  sessions: SessionService;
  repo: SessionRepo;
}

/** Part statuses that will not change any more (a session's own terminal statuses settle too). */
const SETTLED: ReadonlySet<SendOncePartStatus> = new Set([
  "completed",
  "failed",
  "stopped",
  "skipped",
  "unassigned",
]);

/**
 * Whether a part is done: its session settled, or it finished its turn (`idle`, the session
 * stays open for follow-ups), or it never started (skipped, unassigned, conflict reported).
 */
export function partDone(status: SendOncePartStatus): boolean {
  return SETTLED.has(status) || status === "idle" || status === "conflict";
}

/** Part statuses that are not a tracked session of their own; reads keep what the send recorded. */
const NOT_TRACKED: ReadonlySet<SendOncePartStatus> = new Set(["conflict", "skipped", "unassigned"]);

const MAX_TITLE = 80;

function titleOf(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? text;
  const trimmed = line.trim();
  return trimmed.length > MAX_TITLE ? `${trimmed.slice(0, MAX_TITLE - 1)}…` : trimmed;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where `project` is named in `segment`, or -1. Whole words only, any case. */
function mentionAt(segment: string, name: string): number {
  const trimmed = name.trim();
  if (!trimmed) return -1;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?=$|[^\\p{L}\\p{N}_])`, "iu");
  const match = re.exec(segment);
  return match ? match.index + (match[1]?.length ?? 0) : -1;
}

/** Instruction segments: lines, then sentences, so a part can be one sentence of a paragraph. */
function segmentsOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z0-9"'“(`])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Split one instruction into a part per project: each line or sentence goes to the project it
 * names (the first one named wins), consecutive segments for the same project merge, and
 * segments that name none stay together as an unassigned part unless there is only one project
 * to send to. The result is a draft: every part can be reassigned or edited before it is sent.
 */
export function splitInstruction(
  text: string,
  projects: { id: string; name: string }[],
): SendOncePreviewPart[] {
  const parts: SendOncePreviewPart[] = [];
  const push = (project: { id: string; name: string } | null, segment: string) => {
    const last = parts.at(-1);
    if (last && (last.projectId ?? null) === (project?.id ?? null)) {
      last.text = `${last.text}\n${segment}`;
      return;
    }
    parts.push({
      id: `sop_${randomUUID()}`,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      text: segment,
      title: titleOf(segment),
      assigned: Boolean(project),
      reason: project
        ? null
        : projects.length
          ? "No project named in this part"
          : "No projects to send to",
    });
  };

  const segments = segmentsOf(text);
  let mentioned = false;
  for (const segment of segments) {
    let best: { id: string; name: string } | null = null;
    let bestAt = Number.POSITIVE_INFINITY;
    for (const project of projects) {
      const at = mentionAt(segment, project.name);
      if (at === -1) continue;
      if (at < bestAt || (at === bestAt && project.name.length > (best?.name.length ?? 0))) {
        best = project;
        bestAt = at;
      }
    }
    if (best) mentioned = true;
    push(best, segment);
  }
  if (!mentioned && projects.length === 1 && parts.length > 0) {
    const only = projects[0] as { id: string; name: string };
    return [
      {
        id: parts[0]?.id ?? `sop_${randomUUID()}`,
        projectId: only.id,
        projectName: only.name,
        text,
        title: titleOf(text),
        assigned: true,
        reason: null,
      },
    ];
  }
  return parts.length
    ? parts
    : [
        {
          id: `sop_${randomUUID()}`,
          projectId: null,
          projectName: null,
          text,
          title: titleOf(text),
          assigned: false,
          reason: "No projects to send to",
        },
      ];
}

/**
 * Send once (Control page): splits one instruction per project, keeps the editable preview,
 * starts a tracked agent session per part and follows the parts' statuses from their sessions.
 * Previews are drafts, kept in memory; a sent batch is appended to the event log so it survives
 * restarts and is rebuilt from it.
 */
export class SendOnceService {
  /** Editable previews by id; a preview lives until it is sent. */
  private readonly previews = new Map<string, SendOncePreview>();

  constructor(private readonly deps: SendOnceDeps) {}

  private activeProjects(): { id: string; name: string }[] {
    return this.deps.projects
      .list()
      .filter((p) => !p.archivedAt)
      .map((p) => ({ id: p.id, name: p.name }));
  }

  preview(text: string): SendOncePreview {
    const trimmed = text.trim();
    if (!trimmed) throw badRequest("Write an instruction to split", "empty_instruction");
    const preview: SendOncePreview = {
      id: `so_${randomUUID()}`,
      originalText: trimmed,
      parts: splitInstruction(trimmed, this.activeProjects()),
      groupId: null,
      createdAt: new Date().toISOString(),
    };
    this.previews.set(preview.id, preview);
    return preview;
  }

  /**
   * A preview planned from a project group (#34): the brief goes to each project as its own
   * part, in the order given — no splitting by mention. Sent through {@link send}, so its batch
   * carries the group and is tracked like any Send once batch.
   */
  previewForProjects(
    text: string,
    projects: { id: string; name: string }[],
    groupId: string,
  ): SendOncePreview {
    const trimmed = text.trim();
    if (!trimmed) throw badRequest("Write a brief for the cross-project change", "empty_brief");
    if (!projects.length) {
      throw badRequest("This group has no active projects to send to", "group_has_no_projects");
    }
    const preview: SendOncePreview = {
      id: `so_${randomUUID()}`,
      originalText: trimmed,
      parts: projects.map((project) => ({
        id: `sop_${randomUUID()}`,
        projectId: project.id,
        projectName: project.name,
        text: trimmed,
        title: titleOf(trimmed),
        assigned: true,
        reason: null,
      })),
      groupId,
      createdAt: new Date().toISOString(),
    };
    this.previews.set(preview.id, preview);
    return preview;
  }

  /** Apply the user's edits to a preview before sending it. */
  update(id: string, parts: SendOncePreviewPart[]): SendOncePreview {
    const preview = this.previews.get(id);
    if (!preview) throw notFound("Preview not found", "preview_not_found");
    const projects = new Map(this.activeProjects().map((p) => [p.id, p]));
    const cleaned: SendOncePreviewPart[] = [];
    for (const part of parts) {
      const text = part.text.trim();
      if (!text) continue;
      const project = part.projectId ? projects.get(part.projectId) : undefined;
      cleaned.push({
        id: part.id,
        projectId: project?.id ?? null,
        projectName: project?.name ?? null,
        text,
        title: titleOf(text),
        assigned: Boolean(project),
        reason: project ? null : "No project assigned",
      });
    }
    if (!cleaned.length) throw badRequest("Keep at least one part", "no_parts");
    const next: SendOncePreview = { ...preview, parts: cleaned };
    this.previews.set(id, next);
    return next;
  }

  /**
   * Send the edited preview: start one agent session per assigned part and record the batch.
   * A part that cannot start reports why and does not stop the others. `groupId`, when given
   * (a cross-project change, #34), must be the group the preview was planned from. A preview
   * planned from a group enforces that group's membership here, whichever endpoint sends it
   * (the plain Send once endpoint can send a group preview too, and its batch records the
   * group), checked before the preview is claimed so a refused send leaves it sendable.
   */
  async send(previewId: string, parts: SendOncePart[], groupId?: string): Promise<SendOnceResult> {
    const preview = this.previews.get(previewId);
    if (!preview) throw notFound("Preview not found", "preview_not_found");
    if (groupId !== undefined && preview.groupId !== groupId) {
      throw badRequest("This preview was not planned from that group", "preview_not_for_group");
    }
    if (preview.groupId) this.assertGroupMembership(preview.groupId, parts);
    if (!parts.length) throw badRequest("Keep at least one part", "no_parts");
    // Claim the preview before the first await, so a second send of it finds nothing to send.
    this.previews.delete(previewId);
    const projects = new Map(this.activeProjects().map((p) => [p.id, p]));
    const items: SendOnceResultItem[] = [];
    const unassigned: SendOnceUnassigned[] = [];
    for (const part of parts) {
      const text = part.text.trim();
      if (!text) continue;
      const project = part.projectId ? projects.get(part.projectId) : undefined;
      if (!project) {
        unassigned.push({
          partId: part.id,
          text,
          reason: part.projectId ? "The project is gone or archived" : "No project assigned",
        });
        continue;
      }
      const title = part.title?.trim() || titleOf(text);
      const item = await this.startPart({ partId: part.id, project, text, title });
      items.push(item);
    }
    const batch: SendOnceBatch = {
      id: `sob_${randomUUID()}`,
      originalText: preview.originalText,
      // A cross-project change keeps its group (#34); a plain Send once batch has none.
      ...(preview.groupId ? { groupId: preview.groupId } : {}),
      createdAt: new Date().toISOString(),
      items,
      unassigned,
    };
    this.deps.store.append([{ sessionId: null, type: "send_once.sent", payload: { batch } }]);
    return { previewId, batchId: batch.id, items, unassigned };
  }

  /**
   * Every part of a group preview must target a current member of its group (membership as it
   * is now, not when the preview was made). A part with no project stays allowed: it reports
   * unassigned below instead of starting.
   */
  private assertGroupMembership(groupId: string, parts: SendOncePart[]): void {
    const row = this.deps.db
      .select()
      .from(projectGroups)
      .where(eq(projectGroups.id, groupId))
      .get();
    if (!row) throw notFound("Group not found", "group_not_found");
    const member = new Set(row.group.projectIds);
    for (const part of parts) {
      if (part.projectId && !member.has(part.projectId)) {
        throw badRequest("A part's project is not in this group", "project_not_in_group");
      }
    }
  }

  private async startPart(part: {
    partId: string;
    project: { id: string; name: string };
    text: string;
    title: string;
  }): Promise<SendOnceResultItem> {
    const base = {
      partId: part.partId,
      projectId: part.project.id,
      projectName: part.project.name,
      text: part.text,
      title: part.title,
      sessionId: null,
      link: null,
      error: null,
    };
    const req: StartSessionRequest = {
      projectId: part.project.id,
      role: "agent",
      workspace: { mode: "worktree" },
      purpose: part.title,
      title: part.title,
      startedBy: { kind: "user" },
      input: { text: part.text, attachments: [] },
    };
    try {
      const result = await this.deps.sessions.start(req);
      return { ...base, ...this.fromStart(result) };
    } catch (error) {
      return {
        ...base,
        status: "failed",
        done: true,
        error: errorMessage(error),
      };
    }
  }

  private fromStart(result: StartSessionResponse): {
    status: SendOncePartStatus;
    done: boolean;
    sessionId?: string;
    link?: string | null;
    error?: string;
  } {
    if (result.status === "skipped") {
      return { status: "skipped", done: true, error: "Skipped: this work is already running" };
    }
    if (result.status === "conflict") {
      const existing = result.existing[0];
      return {
        status: "conflict",
        done: true,
        sessionId: existing?.sessionId ?? undefined,
        link: existing?.sessionId ? sessionLink(existing.sessionId) : undefined,
        error: existing
          ? `Matches running work: ${existing.purpose}`
          : "Matches work that is already running",
      };
    }
    const sessionId = result.sessionId;
    const session = this.deps.repo.find(sessionId)?.session;
    const status = session?.status ?? (result.status === "queued" ? "queued" : "starting");
    return {
      status,
      done: partDone(status),
      sessionId,
      link: sessionLink(sessionId),
    };
  }

  /** One batch with its parts' statuses refreshed from their sessions. */
  batch(id: string): SendOnceBatch {
    const row = this.deps.db.select().from(sendOnceBatches).where(eq(sendOnceBatches.id, id)).get();
    if (!row) throw notFound("Batch not found", "batch_not_found");
    return this.refresh(row.batch);
  }

  /** The batches sent from one project group (#34), newest first, statuses refreshed. */
  listForGroup(groupId: string, limit = 5): SendOnceBatch[] {
    const rows = this.deps.db.select().from(sendOnceBatches).all();
    return rows
      .filter((r) => r.batch.groupId === groupId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((r) => this.refresh(r.batch));
  }

  /** Recent batches, newest first, with statuses refreshed from their sessions. */
  list(limit = 20): SendOnceBatchesResponse {
    const rows = this.deps.db.select().from(sendOnceBatches).all();
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { batches: rows.slice(0, limit).map((r) => this.refresh(r.batch)) };
  }

  private refresh(batch: SendOnceBatch): SendOnceBatch {
    return {
      ...batch,
      items: batch.items.map((item) => {
        // Not a session of its own: a conflict points at other work (link only), a skipped
        // part never started. Their status is what the send recorded, not the other session's.
        if (!item.sessionId || NOT_TRACKED.has(item.status)) return item;
        const session: Session | undefined = this.deps.repo.find(item.sessionId)?.session;
        if (!session) {
          return {
            ...item,
            status: "failed",
            done: true,
            error: item.error ?? "The session is gone",
          };
        }
        return { ...item, status: session.status, done: partDone(session.status) };
      }),
    };
  }
}

const sessionLink = (sessionId: string) => `/sessions/${sessionId}`;
