/** @codeden/server public API. */

export { drizzleDb } from "./db/client";
export type { NetworkAccess } from "./network/access";
export { isLoopbackAddress, listAddresses } from "./network/addresses";
export { generatePassphrase } from "./network/password";
export { PasswordRuleError, RemoteAccessStore, TrustedOriginError } from "./network/store";
export {
  ensureHome,
  ensureWorktreesRoot,
  type HomePaths,
  homePaths,
  linkedComponent,
  resolveHome,
  resolveWorktrees,
} from "./paths";
export { RunnerClient, RunnerCommandError, type RunnerHostInfo } from "./runner/client";
export { RunnerHub, type RunnerSpec, type RunnersStatus } from "./runner/hub";
export { defaultRunnerLaunch, type RunnerLaunchConfig } from "./runner/launcher";
export { isProcessAlive, readLiveRunnerLock } from "./runner/lock";
export type { RunnerTransport, RunnerTransportHandlers } from "./runner/transport";
export {
  type ExecLinkConfig,
  execLink,
  type LinkProcess,
  openExecTransport,
  spawnLinkProcess,
  sshLink,
} from "./runner/transport-exec";
export { type AppType, type RunningServer, type StartServerOptions, startServer } from "./server";
export { FILE_RESET_NOTICES, fileResetMessage } from "./services/file-reset-notice";
export { GpuProbeService, gpuDoctorRow, probeGpu } from "./services/gpu";
export { projectTypeChecksWarning } from "./services/projects/project-type";
export { checkSetup } from "./services/setup/check-setup";
export {
  compactEvents,
  pruneEvents,
  type StorageChangeReport,
} from "./services/storage/maintenance";
export { maintainFromSettings, StorageMaintenance } from "./services/storage/service";
export { type DatabaseStats, databaseStats } from "./services/storage/sizes";
export {
  appDir,
  applyRollback,
  clearPointer,
  cliEntry,
  installProblem,
  isVersionName,
  listInstalled,
  packageRoot,
  pruneInstalled,
  readPointer,
  rollbackTarget,
  writePointer,
} from "./services/updates/app-dir";
export { type InstallAppOptions, installAppVersion } from "./services/updates/installer";
export { type UpdateResult, writeUpdateResult } from "./services/updates/last-result";
export { fetchLatestVersion, updateRegistry } from "./services/updates/registry";
export { type SelfUpdateHost, UpdateService } from "./services/updates/service";
export { SettingsStore } from "./settings-store";
export { ensureInstallToken, generateToken } from "./token";
