import type { AppTestRun } from "@codeden/contracts";
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

/**
 * Recorded app test runs (#96): one row per `app_test.run` event, written in the same
 * transaction as the event (`apps/server/src/events/projector.ts`), so a restart rebuilds the
 * runs from the log. The whole record is kept as JSON; the columns are what lists read.
 */
export const appTestRuns = sqliteTable(
  "app_test_runs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id"),
    projectId: text("project_id"),
    state: text("state").notNull(),
    run: json<AppTestRun>("run").notNull(),
    startedAt: text("started_at").notNull(),
    endedAt: text("ended_at"),
  },
  (t) => [index("app_test_runs_session").on(t.sessionId, t.startedAt)],
);
