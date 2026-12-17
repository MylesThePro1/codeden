import type { AcpModel } from "../acp/config";
import type { AcpInitializeResult } from "../acp/protocol";

/** What a short-lived `agent acp` showed (`./probe`). */
export interface CursorProbe {
  /** The CLI answered `initialize`: it has the `acp` command. */
  acp: boolean;
  models: AcpModel[];
  current?: string;
  /** Why the ACP server didn't start, when it didn't. */
  error?: string;
  /** What the CLI reported in `initialize` (its capabilities). */
  info?: AcpInitializeResult;
  /**
   * `agent status` said signed in, but listing models asked for a login: the stored login
   * can't be used, and an ACP `authenticate` would open the browser.
   */
  loginRequired?: boolean;
}
