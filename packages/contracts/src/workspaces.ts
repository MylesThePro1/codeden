import { z } from "zod";
import { Id } from "./common";
import { RunnerBackendId } from "./runners";

const Sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
/** Exact recovery objects. Preserve both the index and working tree for explicit saves. */
export const RecoveryPoint = z.object({
  head: Sha,
  branch: z.string().min(1),
  tree: Sha.optional(),
  index: Sha.optional(),
});
export type RecoveryPoint = z.infer<typeof RecoveryPoint>;
/** A complete Git bundle in the private server home, verified against a fresh checkout. */
export const BoxBackup = z.object({
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  refs: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
});
export type BoxBackup = z.infer<typeof BoxBackup>;
/** Public terminal instructions only. The one-time code stays in the Box terminal. */
const BoxLogin = z.object({ name: z.string().min(1), command: z.string().min(1) });
/** Durable ownership, release intent and recovery data on the session event. */
export const WorkspaceState = z.object({
  owner: Id.optional(),
  pinned: z.boolean().optional(),
  backend: RunnerBackendId.optional(),
  recovery: RecoveryPoint.optional(),
  backup: BoxBackup.optional(),
  releasing: z.boolean().optional(),
  generated: z.boolean().optional(),
  retired: z.boolean().optional(),
  paused: z.boolean().optional(),
  /** A remote role with no provisioned runner yet. */
  dormant: z.boolean().optional(),
  /** Recent changes in release outcome, including recurring blockers only once. */
  attempts: z.array(z.object({ at: z.string(), result: z.string() })).optional(),
  /** Admission refused before a provider received the request. */
  waiting: z
    .object({ retryAt: z.string(), reason: z.string(), login: BoxLogin.optional() })
    .optional(),
});
export type WorkspaceState = z.infer<typeof WorkspaceState>;
/** Assessment on the machine hosting the checkout. */
export const WorkspaceInspection = z.object({
  blocker: z.string().nullable(),
  changes: z.boolean(),
  bytes: z.number().nonnegative(),
  head: Sha.nullable(),
  branch: z.string().nullable(),
  singleLinkBytes: z.number().nonnegative(),
});
export type WorkspaceInspection = z.infer<typeof WorkspaceInspection>;
/** One retained or recoverable workspace in the storage dashboard. */
export const StorageRow = z.object({
  sessionId: Id,
  projectId: Id.nullable(),
  title: z.string(),
  backend: RunnerBackendId,
  branch: z.string().nullable(),
  path: z.string(),
  lastUsed: z.string(),
  pinned: z.boolean(),
  state: z.enum(["active", "retained", "saved", "blocked", "paused", "ready", "changes"]),
  reason: z.string(),
  login: BoxLogin.optional(),
  bytes: z.number().nonnegative(),
  singleLinkBytes: z.number().nonnegative(),
  recovery: RecoveryPoint.optional(),
  dueAt: z.string().nullable(),
  retired: z.boolean(),
  retirable: z.boolean(),
  attempts: WorkspaceState.shape.attempts,
});
export type StorageRow = z.infer<typeof StorageRow>;
/** Read-only inventory. Unattributed resources require human inspection. */
export const StorageReport = z.object({
  rows: z.array(StorageRow),
  freeBytes: z.number(),
  /** Server disk used by portable Box backups. */
  backupBytes: z.number().nonnegative().optional(),
  /** Lifetime counters for currently listed Boxes belonging to this installation. */
  boxes: z
    .object({
      count: z.number().int().nonnegative(),
      cpuSeconds: z.number().nonnegative().optional(),
      computeUsd: z.number().nonnegative().optional(),
    })
    .optional(),
  databaseBytes: z.number(),
  unknown: z.array(z.string()),
  branches: z.number(),
  checkpoints: z.number(),
  trashBytes: z.number(),
  artifactBytes: z.number(),
  usage: z.array(
    z.object({
      backend: RunnerBackendId,
      activeMinutes: z.number(),
      estimatedUsd: z.number(),
      /** Monotonic increases observed this UTC month, including released Boxes. */
      observedUsd: z.number().nonnegative().optional(),
      observedCpuSeconds: z.number().nonnegative().optional(),
      /** True if any task has no provider-reported compute charge. */
      incomplete: z.boolean().optional(),
    }),
  ),
});
export type StorageReport = z.infer<typeof StorageReport>;
/** Release always repeats safety checks, independent of any previous inventory. */
export const WorkspaceAction = z.object({
  sessionId: Id,
  action: z.enum([
    "pin",
    "unpin",
    "release",
    "finish",
    "save",
    "backup-box",
    "restore",
    "retire",
    "pause",
    "wake",
  ]),
});
export type WorkspaceAction = z.infer<typeof WorkspaceAction>;
export const WorkspaceResult = z.object({ ok: z.boolean(), message: z.string() });
export type WorkspaceResult = z.infer<typeof WorkspaceResult>;
