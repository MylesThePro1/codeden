import type { AnyServerTool } from "../define";
import { askUser } from "./ask-user";
import {
  browserClick,
  browserEvaluate,
  browserNavigate,
  browserOpenDevServer,
  browserPress,
  browserType,
  browserWait,
} from "./browser";
import { browserRunAppTest } from "./browser-app-test";
import { browserBatch } from "./browser-batch";
import { browserDialog } from "./browser-dialog";
import { browserMouse } from "./browser-mouse";
import { browserFind, browserLogs, browserSnapshot } from "./browser-read";
import { browserScreenshot } from "./browser-screenshot";
import { browserSelect } from "./browser-select";
import { browserHover, browserTabs } from "./browser-tabs";
import { browserUpload } from "./browser-upload";
import { claimPaths } from "./claim-paths";
import { delegateChildren, getDelegateChildren, listDelegateChildren } from "./delegate-children";
import { delegateTask } from "./delegate-task";
import { endLoop } from "./end-loop";
import { factoryTools } from "./factory";
import { factorySetupTools } from "./factory-setup";
import { finish } from "./finish";
import { generateImage } from "./generate-image";
import { githubTools } from "./github";
import { readGroupMemory, updateGroupMemory } from "./group-memory";
import { recallMemory } from "./memory-recall";
import { orchestratorTools } from "./orchestrator";
import { pmTools } from "./pm";
import { repoMap } from "./repo-map";
import { reportProgress } from "./report-progress";
import { backgroundPoll, backgroundStop, runBackground } from "./run-background";
import { shareToChat } from "./share-to-chat";
import { suggestFollowups } from "./suggest-followups";
import { wakeupTools } from "./wakeups";

/** Every CodeDen tool, in the order agents see them. Add new tools here (one file each). */
export const allTools: AnyServerTool[] = [
  reportProgress,
  askUser,
  shareToChat,
  suggestFollowups,
  finish,
  endLoop,
  runBackground,
  backgroundPoll,
  backgroundStop,
  delegateTask,
  listDelegateChildren,
  getDelegateChildren,
  delegateChildren,
  browserNavigate,
  browserSnapshot,
  browserFind,
  browserClick,
  browserType,
  browserPress,
  browserHover,
  browserMouse,
  browserSelect,
  browserUpload,
  browserDialog,
  browserTabs,
  browserBatch,
  browserScreenshot,
  browserLogs,
  browserWait,
  browserEvaluate,
  browserOpenDevServer,
  browserRunAppTest,
  claimPaths,
  generateImage,
  readGroupMemory,
  updateGroupMemory,
  recallMemory,
  repoMap,
  ...orchestratorTools,
  ...pmTools,
  ...wakeupTools,
  ...githubTools,
  ...factoryTools,
  ...factorySetupTools,
];
