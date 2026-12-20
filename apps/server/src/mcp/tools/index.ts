import type { AnyServerTool } from "../define";
import { askUser } from "./ask-user";
import {
  browserClick,
  browserEvaluate,
  browserLogs,
  browserNavigate,
  browserOpenDevServer,
  browserPress,
  browserSnapshot,
  browserType,
  browserWait,
} from "./browser";
import { browserRunAppTest } from "./browser-app-test";
import { browserDialog } from "./browser-dialog";
import { browserMouse } from "./browser-mouse";
import { browserScreenshot } from "./browser-screenshot";
import { browserSelect } from "./browser-select";
import { browserUpload } from "./browser-upload";
import { delegateChildren, getDelegateChildren, listDelegateChildren } from "./delegate-children";
import { delegateTask } from "./delegate-task";
import { factoryTools } from "./factory";
import { finish } from "./finish";
import { generateImage } from "./generate-image";
import { githubTools } from "./github";
import { readGroupMemory, updateGroupMemory } from "./group-memory";
import { orchestratorTools } from "./orchestrator";
import { pmTools } from "./pm";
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
  runBackground,
  backgroundPoll,
  backgroundStop,
  delegateTask,
  listDelegateChildren,
  getDelegateChildren,
  delegateChildren,
  browserNavigate,
  browserSnapshot,
  browserClick,
  browserType,
  browserPress,
  browserMouse,
  browserSelect,
  browserUpload,
  browserDialog,
  browserScreenshot,
  browserLogs,
  browserWait,
  browserEvaluate,
  browserOpenDevServer,
  browserRunAppTest,
  generateImage,
  readGroupMemory,
  updateGroupMemory,
  ...orchestratorTools,
  ...pmTools,
  ...wakeupTools,
  ...githubTools,
  ...factoryTools,
];
