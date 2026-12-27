import type { DenSnapshot, InboxItem } from "@codeden/contracts";
import type { TranscriptState } from "@/lib/transcript/reducer";
import type { AskSources } from "./asks";
import type { DenPage, LiveNeed, SettlingCall } from "./needs";
import type { ResumeResult, StopResult } from "./sayings";

/** What goes in and out of the live engine (`engine.ts`); the hook passes the real ones. */

/** What the engine does to the outside world. */
export interface LiveActions {
  /** To the orchestrator, which the first message starts. */
  send(text: string): Promise<void>;
  /** An answer, by the same calls as the full app's cards. */
  call(call: SettlingCall): Promise<void>;
  /**
   * The kill switch of every factory project, or of the one that is given, and back. Neither
   * throws: what failed is in the result.
   */
  stop(how: "drain" | "now", projectId: string | null): Promise<StopResult>;
  resume(projectId: string | null): Promise<ResumeResult>;
  /** Shows one factory, or all of them. */
  show(projectId: string | null): void;
  /** Begins with a new project, on a page of its own; and back from there. */
  startNew(): void;
  leaveNew(): void;
  /** Shows it in the Den's window, for the question it belongs to. */
  open(page: DenPage, need: LiveNeed): void;
  loadEarlier(): void;
  /** Something was settled here: read the snapshot again. */
  refresh(): void;
}

/** Everything the server has said, as of now. */
export interface LiveData extends Omit<AskSources, "snapshot"> {
  snapshot: DenSnapshot;
  /** The one factory that is shown, by id; null: all of them. `snapshot` always has all. */
  scope: string | null;
  /** Since when a new project is being set up, on the server's clock; null: none is. */
  newSince: number | null;
  /** Undefined until the orchestrator has a conversation. */
  transcript: TranscriptState | undefined;
  /** What waits for the person and isn't asked in the conversation (`elsewhere.ts`). */
  elsewhere: readonly InboxItem[];
  /** An agent didn't stop, however CodeDen tried: an open inbox item says so. */
  isStuck: boolean;
  /** No connection, or the snapshot can't be read any more: what is shown may be out of date. */
  offline: boolean;
}
