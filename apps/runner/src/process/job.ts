import { createRequire } from "node:module";
import { basename } from "node:path";

/**
 * A Windows job object: every program an agent's process starts, and all that those start, is in it
 * from its first moment and can't leave. Parent ids can't tell that much: a program started from
 * Git Bash names a parent that ended at once, so nothing connects it with the agent. Windows ends
 * all of them when the job's last handle closes, so nothing outlives a runner that crashed either.
 */
export interface Job {
  /** Put a process in, right after it was started. */
  add(pid: number): void;
  /** Everything in it that runs. */
  pids(): number[];
}

export interface Usage {
  /** When it started (ms since the epoch): with the pid, which process this is. */
  startedAt: number;
  /** Processor time it has used. */
  cpuMs: number;
  /** Its program, without folder and `.exe`, in lower case. */
  name: string;
}

type Call = (...args: unknown[]) => unknown;
interface Kernel {
  create: Call;
  setInfo: Call;
  queryInfo: Call;
  assign: Call;
  open: Call;
  close: Call;
  times: Call;
  image: Call;
  end: Call;
}

const KILL_ON_JOB_CLOSE = 0x2000;
const BASIC_PROCESS_ID_LIST = 3;
const EXTENDED_LIMIT_INFORMATION = 9;
/** `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` on 64-bit Windows, and its `LimitFlags`. */
const LIMITS_SIZE = 144;
const LIMIT_FLAGS_AT = 16;
const TERMINATE_AND_SET_QUOTA = 0x0101;
const QUERY_LIMITED = 0x1000;
const TERMINATE = 0x0001;
/** From 1601, where Windows' file times begin, to 1970. */
const EPOCH_MS = 11_644_473_600_000;

let loaded: Kernel | null | undefined;

function kernel(): Kernel | null {
  if (loaded !== undefined) return loaded;
  loaded = null;
  if (process.platform !== "win32" || process.arch === "ia32") return loaded;
  try {
    const koffi = createRequire(import.meta.url)("koffi") as typeof import("koffi");
    const lib = koffi.load("kernel32.dll");
    loaded = {
      create: lib.func("void* __stdcall CreateJobObjectW(void*, void*)"),
      setInfo: lib.func("bool __stdcall SetInformationJobObject(void*, int, void*, uint32)"),
      queryInfo: lib.func(
        "bool __stdcall QueryInformationJobObject(void*, int, void*, uint32, void*)",
      ),
      assign: lib.func("bool __stdcall AssignProcessToJobObject(void*, void*)"),
      open: lib.func("void* __stdcall OpenProcess(uint32, bool, uint32)"),
      close: lib.func("bool __stdcall CloseHandle(void*)"),
      times: lib.func("bool __stdcall GetProcessTimes(void*, void*, void*, void*, void*)"),
      end: lib.func("bool __stdcall TerminateProcess(void*, uint32)"),
      image: lib.func("bool __stdcall QueryFullProcessImageNameW(void*, uint32, void*, void*)"),
    };
  } catch {
    // Without it, what an agent started is told from parent ids alone.
  }
  return loaded;
}

/** A new job, or null where there are none (not Windows, or its library can't be loaded). */
export function createJob(): Job | null {
  const k = kernel();
  if (!k) return null;
  const job = k.create(null, null);
  if (!job) return null;
  const limits = Buffer.alloc(LIMITS_SIZE);
  limits.writeUInt32LE(KILL_ON_JOB_CLOSE, LIMIT_FLAGS_AT);
  if (!k.setInfo(job, EXTENDED_LIMIT_INFORMATION, limits, LIMITS_SIZE)) {
    k.close(job);
    return null;
  }
  return {
    add(pid) {
      const handle = k.open(TERMINATE_AND_SET_QUOTA, false, pid);
      if (!handle) return;
      k.assign(job, handle);
      k.close(handle);
    },
    pids() {
      for (let room = 256; room <= 65_536; room *= 4) {
        const list = Buffer.alloc(8 + room * 8);
        // Fails when there are more than fit.
        if (!k.queryInfo(job, BASIC_PROCESS_ID_LIST, list, list.length, null)) continue;
        const count = list.readUInt32LE(4);
        return Array.from({ length: count }, (_, i) => Number(list.readBigUInt64LE(8 + i * 8)));
      }
      return [];
    },
  };
}

/** What a process is and how much it has used; null when it is gone or can't be read. */
export function usageOf(pid: number): Usage | null {
  const k = kernel();
  const handle = k?.open(QUERY_LIMITED, false, pid);
  if (!k || !handle) return null;
  try {
    const [created, exited, inKernel, inUser] = [0, 0, 0, 0].map(() => Buffer.alloc(8)) as [
      Buffer,
      Buffer,
      Buffer,
      Buffer,
    ];
    if (!k.times(handle, created, exited, inKernel, inUser)) return null;
    // It has ended, and somebody still holds on to it.
    if (exited.readBigUInt64LE() !== 0n) return null;
    const path = Buffer.alloc(2_048);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(path.length / 2);
    if (!k.image(handle, 0, path, length)) return null;
    const ms = (time: Buffer) => Number(time.readBigUInt64LE() / 10_000n);
    const file = path.toString("utf16le", 0, length.readUInt32LE() * 2);
    return {
      startedAt: ms(created) - EPOCH_MS,
      cpuMs: ms(inKernel) + ms(inUser),
      name: basename(file)
        .toLowerCase()
        .replace(/\.exe$/, ""),
    };
  } finally {
    k.close(handle);
  }
}

/**
 * Ends this very process at once: its handle is held meanwhile, so its id can't become another's.
 * False when it isn't that one any more, or can't be ended this way.
 */
export function endNow(pid: number, isIt: (startedAt: number) => boolean): boolean {
  const k = kernel();
  const handle = k?.open(TERMINATE, false, pid);
  if (!k || !handle) return false;
  try {
    const usage = usageOf(pid);
    return usage !== null && isIt(usage.startedAt) && k.end(handle, 1) === true;
  } finally {
    k.close(handle);
  }
}
