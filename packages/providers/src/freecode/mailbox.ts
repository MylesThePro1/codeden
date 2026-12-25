import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface FreecodeMessage {
  role: "user" | "freecode";
  text: string;
}

/** One CodeDen message for freecode's agent. */
export interface FreecodeJob {
  model: string;
  cwd: string;
  branch?: string;
  instructions?: string;
  history: FreecodeMessage[];
  text: string;
}

export interface FreecodeReply {
  type: "say" | "done" | "failed";
  text: string;
}

/** `wait` runs again at least every 90 s, so a listener quiet for longer is gone. */
const LISTENING_MS = 4 * 60_000;
/** A chat's kept messages: the newest ones, up to this many characters. */
const HISTORY_CHARS = 24_000;

/**
 * The folder CodeDen and freecode's agent share (`~/.freecode/codeden`). CodeDen writes a
 * message as `jobs/<id>.new.json`; the skill's helper claims it by renaming it to
 * `<id>.work.json`, appends replies to `<id>.log` and leaves `<id>.done.json` when finished.
 * CodeDen deletes them all when the turn ends, which is also how the agent learns that a
 * message was stopped.
 */
export class FreecodeMailbox {
  private readonly jobs: string;
  private readonly chats: string;

  constructor(
    private readonly root: string,
    /** Whether the app is known to be closed, so nothing it left behind counts. */
    private readonly closed: () => boolean = () => false,
  ) {
    this.jobs = join(root, "jobs");
    this.chats = join(root, "chats");
  }

  async post(job: FreecodeJob): Promise<string> {
    const id = randomUUID().slice(0, 13);
    await mkdir(this.jobs, { recursive: true });
    const draft = join(this.jobs, `${id}.tmp`);
    await writeFile(draft, JSON.stringify({ id, at: Date.now(), ...job }));
    await rename(draft, join(this.jobs, `${id}.new.json`));
    return id;
  }

  /** Whether the agent took the message; while it hasn't, marks it as still wanted. */
  async claimed(id: string): Promise<boolean> {
    const now = new Date();
    return utimes(join(this.jobs, `${id}.new.json`), now, now).then(
      () => false,
      () => true,
    );
  }

  /** Put back a message whose agent is gone, for the next one that listens. */
  async release(id: string): Promise<void> {
    await rename(join(this.jobs, `${id}.work.json`), join(this.jobs, `${id}.new.json`)).catch(
      () => undefined,
    );
  }

  /** Whole reply lines after the first `skip`. */
  async replies(id: string, skip: number): Promise<FreecodeReply[]> {
    const raw = await readFile(join(this.jobs, `${id}.log`), "utf8").catch(() => "");
    return raw
      .slice(0, raw.lastIndexOf("\n") + 1)
      .split("\n")
      .filter(Boolean)
      .slice(skip)
      .map((line) => JSON.parse(line) as FreecodeReply);
  }

  async remove(id: string): Promise<void> {
    for (const end of ["new.json", "work.json", "done.json", "log"]) {
      await rm(join(this.jobs, `${id}.${end}`), { force: true });
    }
  }

  /** Whether an agent in the freecode app waits for this model's messages, or works on one. */
  async listening(model: string, now = Date.now()): Promise<boolean> {
    if (this.closed()) return false;
    const seen = await stat(join(this.root, "listeners", model)).catch(() => null);
    if (seen && now - seen.mtimeMs < LISTENING_MS) return true;
    for (const file of await readdir(this.jobs).catch(() => [])) {
      if (!file.endsWith(".work.json")) continue;
      const job = await readFile(join(this.jobs, file), "utf8").catch(() => "{}");
      if ((JSON.parse(job) as Partial<FreecodeJob>).model === model) return true;
    }
    return false;
  }

  async history(chat: string): Promise<FreecodeMessage[]> {
    const raw = await readFile(join(this.chats, `${chat}.json`), "utf8").catch(() => "[]");
    return JSON.parse(raw) as FreecodeMessage[];
  }

  async remember(chat: string, messages: FreecodeMessage[]): Promise<void> {
    const kept: FreecodeMessage[] = [];
    let size = 0;
    for (const message of messages.toReversed()) {
      size += message.text.length;
      if (size > HISTORY_CHARS && kept.length > 0) break;
      kept.unshift(message);
    }
    await mkdir(this.chats, { recursive: true });
    await writeFile(join(this.chats, `${chat}.json`), JSON.stringify(kept));
  }
}
