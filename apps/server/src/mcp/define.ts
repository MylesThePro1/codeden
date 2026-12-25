import type { Role, ToolContext, ToolScope } from "@codeden/contracts";
import type { z } from "zod";
import type { BrowserAgent } from "../services/browser/browser-service";
import type { AppServices } from "../services/container";

/** What a tool handler gets: the caller (from its token) plus the application services. */
export type ServerToolContext<S extends ToolScope = ToolScope> = ToolContext<S> & {
  services: AppServices;
  /** What the agent's client sent along with the call (MCP `_meta`), as it is: untrusted. */
  meta?: Record<string, unknown>;
  /** Set for the steps of a `browser_batch`: whose call it is, already found out. */
  browserAgent?: BrowserAgent;
};

/**
 * What a tool does to the world, as MCP clients read it (`annotations` in `tools/list`): honest
 * hints for modes that gate a call on them (Cursor's `ask` mode refuses tools that don't say they
 * only read), never a permission. The registry's role check and the provider policy decide what
 * may run, whatever is declared here.
 *
 * Every hint is declared explicitly, so none falls back on MCP's defaults (`readOnlyHint` false,
 * `destructiveHint` true, `idempotentHint` false, `openWorldHint` true).
 */
export interface ToolAnnotations {
  /** It only reads: nothing in its environment changes (no writes, messages or started work). */
  readOnlyHint: boolean;
  /** It may delete, stop, cancel, skip, close or overwrite existing work or state. */
  destructiveHint: boolean;
  /** Calling it again with the same arguments leaves the same state (reads and setters). */
  idempotentHint: boolean;
  /** It acts on an open world of external entities (GitHub, the user, another agent, a model). */
  openWorldHint: boolean;
}

/**
 * A CodeDen tool (§8.3): one registry, exposed to agents over MCP and callable by API
 * handlers, so agents and the UI share the same services and can never drift apart.
 */
export interface ServerTool<TInput extends z.ZodType = z.ZodType, S extends ToolScope = ToolScope> {
  /** snake_case, unique across the registry. */
  name: string;
  /** Shown to agents; written for a model. */
  description: string;
  /** Roles that see and may call the tool; it is not listed for anyone else. */
  roles: readonly Role[];
  /** What the handler is bound to, resolved from the caller's token. */
  scope: S;
  input: TInput;
  /**
   * What the tool does to the world, for MCP clients that gate calls on it (see
   * {@link ToolAnnotations}). Declare it for every tool an agent or role can call.
   */
  annotations?: ToolAnnotations;
  /** Core tools load upfront; the rest may be deferred behind the agent's tool search. */
  alwaysLoad?: boolean;
  /**
   * Hidden when false (e.g. a tool whose engine is not configured, or GitHub tools in a
   * local-only project). `caller` is the token's project and session when known.
   */
  isAvailable?: (services: AppServices, caller?: ToolAvailabilityContext) => boolean;
  /**
   * Descriptions of top-level input parameters that depend on the server's state when the tools
   * are listed (e.g. which providers are loaded and ready), keyed by parameter name. They replace
   * the schema's own description in the listing only; validation doesn't change.
   */
  describeInput?: (
    services: AppServices,
    caller?: ToolAvailabilityContext,
  ) => Promise<Record<string, string>>;
  /** Returns text (or a JSON-serialisable value) for the agent. */
  handler: (input: z.output<TInput>, ctx: ServerToolContext<S>) => Promise<unknown>;
}

/** Who a tool list is for, so tools can hide themselves per project. */
export interface ToolAvailabilityContext {
  projectId: string | null;
  sessionId: string | null;
}

/** Identity helper that infers a tool's input and scope types. */
export function defineTool<TInput extends z.ZodType, S extends ToolScope>(
  tool: ServerTool<TInput, S>,
): ServerTool<TInput, S> {
  return tool;
}

/** Any tool, for registries. */
// biome-ignore lint/suspicious/noExplicitAny: registries hold heterogeneous tools.
export type AnyServerTool = ServerTool<any, ToolScope>;

/** An image returned to the agent next to the text (MCP `image` content). */
export interface ToolImage {
  /** Base64 data. */
  data: string;
  mediaType: string;
}

/** A handler result with images, e.g. a browser screenshot the agent should see. */
export class ToolOutput {
  constructor(
    readonly text: string,
    readonly images: ToolImage[] = [],
  ) {}
}

/** A tool failure reported to the agent as an MCP error result (not a protocol error). */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}
