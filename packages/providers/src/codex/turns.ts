import type { ThreadTurnsListResponse, Turn } from "./protocol/v2";
import type { CodexRpc } from "./rpc";

/** Turns read per page, and the most pages searched for one turn. */
const TURNS_PAGE = 100;
const MAX_PAGES = 50;

/**
 * One turn of a thread as Codex stored it (`thread/turns/list`), or undefined when it can't be
 * read: an app-server without the method, a thread it hasn't loaded, or a turn not persisted
 * yet. Newest first, so a running or just-finished turn is on the first page.
 */
export async function storedTurn(
  rpc: CodexRpc,
  threadId: string,
  turnId: string,
): Promise<Turn | undefined> {
  let cursor: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const res: ThreadTurnsListResponse = await rpc.request<ThreadTurnsListResponse>(
        "thread/turns/list",
        { threadId, limit: TURNS_PAGE, itemsView: "notLoaded", ...(cursor ? { cursor } : {}) },
      );
      const turn = res.data.find((t) => t.id === turnId);
      if (turn) return turn;
      cursor = res.nextCursor;
      if (!cursor) return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
