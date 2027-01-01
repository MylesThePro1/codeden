import {
  ArchiveSessionRequest,
  acpSecretKey,
  type CompactSessionResponse,
  EditQueuedMessageRequest,
  ForkSessionRequest,
  type ForkSessionResponse,
  HandoffSessionRequest,
  type HandoffSessionResponse,
  LimitedActionRequest,
  ListSessionsQuery,
  type QueuedMessageList,
  RespondRequest,
  ReviewSessionRequest,
  type ReviewSessionResponse,
  RewindPreviewQuery,
  type RewindPreviewResponse,
  RewindSessionRequest,
  type RewindSessionResponse,
  SendMessageRequest,
  type SessionTranscriptExport,
  StartLoopRequest,
  StartSessionRequest,
  SteerRequest,
  ThreadItemsQuery,
  type ToolOutputResponse,
  UpdateSessionRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { badRequest, notFound } from "../services/errors";
import { clientItemRecord } from "../services/sessions/client-items";
import { exportSessionTranscript } from "../services/sessions/transcript-export";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/sessions`: start (with conflict handling), message, steer, interrupt, compact, respond, stop, limited choices,
 * fork, handoff, review, export as Markdown, archive (removes the worktree, §9), unarchive and the
 * queued-message tray. `installToken` is hidden from exports wherever it appears.
 */
export function sessionRoutes(s: AppServices, installToken: string) {
  return (
    new Hono()
      // Old archived sessions live in cold storage until read or unarchived (#640). Restores are
      // serialized with the archiver and return immediately for sessions without an archive.
      .use("/:id", async (c, next) => {
        const id = c.req.param("id");
        if (id) await s.sessionArchive.restore(id);
        await next();
      })
      .use("/:id/*", async (c, next) => {
        const id = c.req.param("id");
        if (id) await s.sessionArchive.restore(id);
        await next();
      })
      .get("/", queryOf(ListSessionsQuery), (c) => c.json(s.sessionRepo.list(c.req.valid("query"))))
      .post("/", jsonBody(StartSessionRequest), async (c) => {
        const req = c.req.valid("json");
        const result = await s.sessions.start(req);
        if (result.status !== "conflict") {
          // A new version of a request that had an open conflict: that conflict is done.
          s.orchestration.conflicts.closeReplaced(req, result);
          return c.json(result, 200);
        }
        // Persist the conflict (inbox item) so it can be resolved later (§8.4); it replaces the
        // open conflict of an earlier version of the same request.
        const record = s.orchestration.conflicts.record(req, result.existing);
        return c.json({ ...result, conflictId: record.id }, 409);
      })
      .get("/:id", (c) => c.json(s.sessions.detail(c.req.param("id"))))
      // Delegate children of a parent session (read-only: session rows + usage ledger + record).
      .get("/:id/delegates", (c) => {
        const children = s.delegate.childrenOf(c.req.param("id"));
        return c.json(
          children.map(({ session, record }) => ({
            session,
            record,
            usage: s.sessionRepo.find(session.id)?.usage ?? null,
          })),
        );
      })
      .get("/:id/delegate-children", (c) => {
        const children = s.delegate.childrenOf(c.req.param("id"));
        return c.json(
          children.map(({ session, record }) => ({
            session,
            record,
            usage: s.sessionRepo.find(session.id)?.usage ?? null,
          })),
        );
      })
      .patch("/:id", jsonBody(UpdateSessionRequest), async (c) =>
        c.json(await s.sessions.update(c.req.param("id"), c.req.valid("json"))),
      )
      .post("/:id/messages", jsonBody(SendMessageRequest), async (c) =>
        c.json(await s.sessions.send(c.req.param("id"), c.req.valid("json"))),
      )
      .post("/:id/steer", jsonBody(SteerRequest), async (c) => {
        await s.sessions.steer(c.req.param("id"), c.req.valid("json").input);
        return c.json({ ok: true as const });
      })
      .post("/:id/interrupt", async (c) => {
        // The composer's Stop: ended first, so a failed interrupt can't leave it repeating.
        s.loops.end(c.req.param("id"), "you stopped the session");
        await s.sessions.interrupt(c.req.param("id"));
        return c.json({ ok: true as const });
      })
      // "Compact now": the provider compacts the conversation as a turn of its own; 409 when it can't.
      .post("/:id/compact", async (c) => {
        const body: CompactSessionResponse = await s.sessions.compact(c.req.param("id"));
        return c.json(body);
      })
      // What a code rewind to a turn would lose (the dialog lists it before confirming, §9).
      .get("/:id/rewind-preview", queryOf(RewindPreviewQuery), async (c) => {
        const body: RewindPreviewResponse = await s.sessions.rewindPreview(
          c.req.param("id"),
          c.req.valid("query").turnId,
        );
        return c.json(body);
      })
      // In-place rewind to the end of a turn: code, conversation, or both (§9); 409 when it can't.
      .post("/:id/rewind", jsonBody(RewindSessionRequest), async (c) => {
        const body: RewindSessionResponse = await s.sessions.rewind(
          c.req.param("id"),
          c.req.valid("json"),
        );
        return c.json(body);
      })
      .post("/:id/respond", jsonBody(RespondRequest), async (c) => {
        await s.sessions.respond(c.req.param("id"), c.req.valid("json"));
        return c.json({ ok: true as const });
      })
      .post("/:id/stop", async (c) => {
        s.loops.end(c.req.param("id"), "you stopped the session");
        return c.json(await s.sessions.stop(c.req.param("id")));
      })
      // The session's repeating prompt (`/loop`).
      .get("/:id/loop", (c) => c.json({ loop: s.loops.get(c.req.param("id")) }))
      .put("/:id/loop", jsonBody(StartLoopRequest), async (c) =>
        c.json({ loop: await s.loops.set(c.req.param("id"), c.req.valid("json")) }),
      )
      .delete("/:id/loop", (c) => {
        s.loops.end(c.req.param("id"), "you stopped it");
        return c.json({ loop: null });
      })
      // The limited state's choices (#89): snooze / resume at reset / resume now / stop.
      .post("/:id/limited", jsonBody(LimitedActionRequest), async (c) =>
        c.json(await s.limited.choose(c.req.param("id"), c.req.valid("json").action)),
      )
      // A new session continuing this one's conversation and code (§9); 409 when it can't.
      .post("/:id/fork", jsonBody(ForkSessionRequest), async (c) => {
        const body: ForkSessionResponse = await s.sessions.fork(
          c.req.param("id"),
          c.req.valid("json"),
        );
        return c.json(body);
      })
      // A new session, on any provider, with this one's code and a brief of its work (§9).
      .post("/:id/handoff", jsonBody(HandoffSessionRequest), async (c) => {
        const body: HandoffSessionResponse = await s.sessions.handoff(
          c.req.param("id"),
          c.req.valid("json"),
        );
        return c.json(body);
      })
      // A read-only session, on any provider, that reviews this one's changes (§9).
      .post("/:id/review", jsonBody(ReviewSessionRequest), async (c) => {
        const body: ReviewSessionResponse = await s.sessions.review(
          c.req.param("id"),
          c.req.valid("json"),
        );
        return c.json(body);
      })
      // The transcript as Markdown, secrets redacted, to copy or download and share (§13).
      .get("/:id/export", async (c) => {
        const session = s.sessionRepo.find(c.req.param("id"))?.session;
        const body: SessionTranscriptExport = await exportSessionTranscript(s, c.req.param("id"), {
          knownSecrets: [installToken, ...(await acpSecrets(s, session?.provider))],
        });
        return c.json(body);
      })
      .post("/:id/archive", jsonBody(ArchiveSessionRequest), async (c) =>
        c.json(await s.worktreeCleanup.archive(c.req.param("id"), c.req.valid("json"))),
      )
      .post("/:id/unarchive", (c) => c.json(s.worktreeCleanup.unarchive(c.req.param("id"))))
      // Stop automatic retries of a failing worktree removal (#128); the session is returned
      // with its persisted cleanup state (cancelled, no next retry).
      .post("/:id/worktree-cleanup/cancel", (c) =>
        c.json(s.worktreeCleanup.cancelRemoval(c.req.param("id"))),
      )
      // The queued-message tray. Each answers 409 `already_sent` once delivery took the message.
      .get("/:id/queue", (c) => {
        const body: QueuedMessageList = s.queue.list(c.req.param("id"));
        return c.json(body);
      })
      .patch("/:id/queue/:messageId", jsonBody(EditQueuedMessageRequest), (c) =>
        c.json(s.queue.edit(c.req.param("id"), c.req.param("messageId"), c.req.valid("json").text)),
      )
      .delete("/:id/queue/:messageId", (c) => {
        s.queue.delete(c.req.param("id"), c.req.param("messageId"));
        return c.json({ ok: true as const });
      })
      .post("/:id/queue/:messageId/send-now", async (c) =>
        c.json(await s.queue.sendNow(c.req.param("id"), c.req.param("messageId"))),
      )
      .get("/:id/threads/:threadId/items", queryOf(ThreadItemsQuery), (c) => {
        const id = c.req.param("id");
        s.sessionRepo.get(id);
        const page = s.sessionRepo.threadPage(id, c.req.param("threadId"), c.req.valid("query"));
        return c.json({ ...page, items: page.items.map((r) => clientItemRecord(r, s.artifacts)) });
      })
      .get("/:id/items/:itemId/output", (c) => {
        const record = s.sessionRepo.item(c.req.param("id"), c.req.param("itemId"));
        if (!record) throw notFound("No such item", "item_not_found");
        const { item } = record;
        if (item.kind !== "tool_call") throw badRequest("Only tool calls have output", "no_output");
        const text = item.output?.text ?? "";
        const totalBytes = Buffer.byteLength(text, "utf8");
        const body: ToolOutputResponse = {
          itemId: item.id,
          text,
          totalBytes,
          truncated: item.output?.truncated ?? false,
          outputBytes: Math.max(totalBytes, item.output?.totalBytes ?? totalBytes),
        };
        return c.json(body);
      })
  );
}

/** The keychain values of a registered ACP agent's env vars, for redacting an export. */
async function acpSecrets(s: AppServices, provider: string | undefined): Promise<string[]> {
  const agent = provider
    ? s.settings.get().providers.acpAgents.find((a) => a.id === provider)
    : undefined;
  if (!agent) return [];
  const values = await Promise.all(
    agent.envKeys.map((env) => s.secrets.get(acpSecretKey(agent.id, env))),
  );
  return values.filter((value): value is string => !!value);
}
