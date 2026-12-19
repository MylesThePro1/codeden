import { randomUUID } from "node:crypto";
import {
  type Decision,
  type DecisionScope,
  type DecisionScopeGroup,
  type DecisionTopicHistory,
  type ListDecisionsResponse,
  normalizeDecisionTopic,
  type RecordDecisionRequest,
  type RecordDecisionResponse,
} from "@codeden/contracts";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { decisions } from "../db/schema-orchestration";
import { badRequest } from "./errors";
import type { ProjectService } from "./projects/project-service";

type DecisionRow = typeof decisions.$inferSelect;

function scopeOf(row: Pick<DecisionRow, "scopeKind" | "projectId">): DecisionScope {
  return row.scopeKind === "project" && row.projectId
    ? { kind: "project", projectId: row.projectId }
    : { kind: "global" };
}

function rowToDecision(row: DecisionRow): Decision {
  return {
    id: row.id,
    scope: scopeOf(row),
    topic: row.topic,
    topicKey: row.topicKey,
    body: row.body,
    createdBy: "owner",
    createdAt: row.createdAt,
    supersedesId: row.supersedesId ?? null,
    status: row.status,
  };
}

function scopeWhere(scope: DecisionScope) {
  return scope.kind === "global"
    ? and(eq(decisions.scopeKind, "global"), isNull(decisions.projectId))
    : and(eq(decisions.scopeKind, "project"), eq(decisions.projectId, scope.projectId));
}

function scopeKey(scope: DecisionScope): string {
  return scope.kind === "global" ? "global" : `project:${scope.projectId}`;
}

export interface DecisionsServiceDeps {
  db: Db;
  projects: Pick<ProjectService, "list" | "get">;
  now?: () => string;
}

/**
 * Owner decisions (#216): record-once, topic-keyed, superseding decisions injected into sessions.
 * Only the newest active decision per scope+topic is followed; history is kept.
 */
export class DecisionsService {
  private readonly now: () => string;
  constructor(private readonly deps: DecisionsServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  /** Active decisions for a session's context: global + the session's project, newest per topic. */
  activeForSession(projectId: string | null): Decision[] {
    const out: Decision[] = [];
    out.push(...this.activeForScope({ kind: "global" }));
    if (projectId) out.push(...this.activeForScope({ kind: "project", projectId }));
    return out;
  }

  /** Active decisions for one scope, newest per topic (one per topicKey). */
  activeForScope(scope: DecisionScope): Decision[] {
    const rows = this.deps.db
      .select()
      .from(decisions)
      .where(and(scopeWhere(scope), eq(decisions.status, "active")))
      .orderBy(desc(decisions.createdAt), desc(decisions.id))
      .all();
    const seen = new Set<string>();
    const out: Decision[] = [];
    for (const row of rows) {
      if (seen.has(row.topicKey)) continue;
      seen.add(row.topicKey);
      out.push(rowToDecision(row));
    }
    return out;
  }

  /** List grouped by scope (global first, then projects that have decisions or exist). */
  list(projectId?: string): ListDecisionsResponse {
    const all = this.deps.db
      .select()
      .from(decisions)
      .orderBy(desc(decisions.createdAt), desc(decisions.id))
      .all();
    const byScope = new Map<string, { scope: DecisionScope; rows: DecisionRow[] }>();
    for (const row of all) {
      const scope = scopeOf(row);
      const key = scopeKey(scope);
      if (
        projectId &&
        !(scope.kind === "project" && scope.projectId === projectId) &&
        scope.kind !== "global"
      )
        continue;
      const entry = byScope.get(key) ?? { scope, rows: [] };
      entry.rows.push(row);
      byScope.set(key, entry);
    }

    const projectNames = new Map<string, string>(
      this.deps.projects.list({ includeArchived: true }).map((p) => [p.id, p.name] as const),
    );
    const groups: DecisionScopeGroup[] = [];

    const global = byScope.get("global");
    if (global) groups.push(this.toGroup(global.scope, null, global.rows));
    else groups.push({ scope: { kind: "global" }, projectName: null, topics: [] });

    // project scopes: include requested project even if empty, plus any with rows
    const projectIds = new Set<string>();
    for (const [_key, entry] of byScope) {
      if (entry.scope.kind === "project") projectIds.add(entry.scope.projectId);
    }
    if (projectId) projectIds.add(projectId);
    // stable order by project name/id
    const ordered = [...projectIds].sort((a, b) =>
      (projectNames.get(a) ?? a).localeCompare(projectNames.get(b) ?? b),
    );
    for (const pid of ordered) {
      const key = `project:${pid}`;
      const entry = byScope.get(key);
      groups.push(
        this.toGroup(
          { kind: "project", projectId: pid },
          projectNames.get(pid) ?? pid,
          entry?.rows ?? [],
        ),
      );
    }
    return { groups };
  }

  private toGroup(
    scope: DecisionScope,
    projectName: string | null,
    rows: DecisionRow[],
  ): DecisionScopeGroup {
    const byTopic = new Map<string, DecisionRow[]>();
    for (const row of rows) {
      const arr = byTopic.get(row.topicKey) ?? [];
      arr.push(row);
      byTopic.set(row.topicKey, arr);
    }
    const topics: DecisionTopicHistory[] = [];
    for (const [, topicRows] of byTopic) {
      // rows already newest first
      const active = topicRows.find((r) => r.status === "active") ?? topicRows[0];
      if (!active) continue;
      const history = topicRows.filter((r) => r.id !== active.id).map(rowToDecision);
      topics.push({ active: rowToDecision(active), history });
    }
    // topics newest-first by active.createdAt
    topics.sort(
      (a, b) =>
        b.active.createdAt.localeCompare(a.active.createdAt) ||
        (a.active.id < b.active.id ? 1 : -1),
    );
    return { scope, projectName, topics };
  }

  record(req: RecordDecisionRequest): RecordDecisionResponse {
    const topic = req.topic.trim();
    const topicKey = normalizeDecisionTopic(topic);
    if (!topicKey) {
      throw badRequest("Topic is empty after normalization", "invalid_topic");
    }
    const body = req.body.trim();
    const scope = req.scope;
    if (scope.kind === "project") {
      // validate project exists
      this.deps.projects.get(scope.projectId);
    }
    const now = this.now();
    const newId = `dec_${randomUUID()}`;

    return this.deps.db.transaction((tx) => {
      const current = tx
        .select()
        .from(decisions)
        .where(
          and(scopeWhere(scope), eq(decisions.topicKey, topicKey), eq(decisions.status, "active")),
        )
        .orderBy(desc(decisions.createdAt), desc(decisions.id))
        .all();

      let superseded: Decision | null = null;
      for (const row of current) {
        tx.update(decisions).set({ status: "superseded" }).where(eq(decisions.id, row.id)).run();
        if (!superseded) superseded = rowToDecision({ ...row, status: "superseded" });
      }

      const row: DecisionRow = {
        id: newId,
        scopeKind: scope.kind,
        projectId: scope.kind === "project" ? scope.projectId : null,
        topic,
        topicKey,
        body,
        createdBy: "owner",
        createdAt: now,
        supersedesId: superseded?.id ?? null,
        status: "active",
      };
      tx.insert(decisions).values(row).run();
      return { decision: rowToDecision(row), superseded };
    });
  }
}
