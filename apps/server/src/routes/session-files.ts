import { SessionFileQuery, WriteSessionFileRequest } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { conflict } from "../services/errors";
import {
  listSessionFiles,
  readSessionFile,
  writeSessionFile,
} from "../services/files/session-files";
import { assertProjectActive } from "../services/sessions/archived-project";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/sessions/:id/files` (§12.3): the session's working folder wherever it is
 * (`WorkspaceFs`) — the file tree, the viewer's read and the Files tab's Edit mode, which
 * writes UTF-8 back through the same path guards. Archived sessions (their project's or their
 * own) are read-only, like the rest of their surface.
 */
export function sessionFileRoutes(s: AppServices) {
  const files = (id: string) => s.workspaceFs(s.sessionRepo.get(id));
  const session = (id: string) => s.sessionRepo.get(id);
  return new Hono()
    .get("/:id/files", async (c) => c.json(await listSessionFiles(files(c.req.param("id")))))
    .get("/:id/files/content", queryOf(SessionFileQuery), async (c) =>
      c.json(await readSessionFile(files(c.req.param("id")), c.req.valid("query").path)),
    )
    .put("/:id/files/content", jsonBody(WriteSessionFileRequest), async (c) => {
      const one = session(c.req.param("id"));
      if (one.archivedAt) {
        throw conflict("This session is archived and read-only.", "session_archived");
      }
      assertProjectActive(s.projects, one);
      return c.json(await writeSessionFile(files(one.id), c.req.valid("json")));
    });
}
