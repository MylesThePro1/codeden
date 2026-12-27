import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Folder name of the skill freecode loads from `~/.freecode/skills`. */
export const FREECODE_SKILL = "codeden-chat";

const SKILL_MD = `---
name: codeden-chat
description: Answer messages sent from CodeDen chats. Use when asked to "listen to CodeDen" with a model name. Waits for a message, does the work in the folder it names, sends the reply back, then waits for the next one.
---

# Answer CodeDen chats

CodeDen shows your replies in its own chat window. The user reads them there, not here.

The helper is \`codeden.mjs\`, next to this file. Run it as:
\`node "$HOME/.freecode/skills/codeden-chat/codeden.mjs" <command>\`

## The loop

1. Run \`wait <model>\` with your shell tool and \`background: true\`, using the model name you were given (for example \`helium\`). If you were also given a chat name, add it: \`wait helium a\`. Then end your turn. The command ends when a message arrives, and that wakes this chat with its output. Don't check on it, don't start a second one, and don't wait in the foreground.
2. The output is a message with an id, a folder and what the user wants. Work only in that folder. Read its \`AGENTS.md\` first if there is one.
3. While you work, send short updates: \`say <id> "Found the cause, writing a test."\` For long or multi-line text, write it to a temporary file outside the project and use \`say <id> --file <path>\`.
4. To open a pull request, commit, then run \`pr <id> "title" --file <description file>\`. CodeDen pushes the branch, opens it and prints its address. Don't use \`gh\` for this: it isn't signed in here.
5. When you are finished, send the full answer with \`done <id> --file <path>\` or \`done <id> "text"\`. If you could not do it, use \`failed <id> "reason"\`.
6. Go back to step 1: start \`wait\` in the background again, then end your turn. If it printed \`NO MESSAGE YET\`, do the same.

If a command prints \`STOPPED\`, the user cancelled that message: stop working on it and go back to step 1.

## Rules

- Each message belongs to its own CodeDen chat. Use the earlier messages it prints, and don't mix it up with other chats.
- The folder is already on the right git branch. Commit there; don't switch branches or create worktrees.
- Say what really happened. Never claim a check passed if you did not run it.
- Never merge, force-push, push to the default branch or deploy unless the message asks for it.
- Never read, print or commit passwords, keys, tokens or \`.env\` files.
`;

const HELPER = `import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = process.env.CODEDEN_FREECODE_DIR ?? join(homedir(), ".freecode", "codeden");
const jobs = join(root, "jobs"), listeners = join(root, "listeners");
const [command, first, ...rest] = process.argv.slice(2);
// Which chat took a message, so several chats can answer one model side by side.
const chat = command === "wait" ? (rest[0] ?? "") : "";
const stop = (message) => { console.error(message); process.exit(1); };
if (!/^[\\w.-]+$/.test(first ?? "")) stop("Commands: wait <model> [chat name], say <id> <text>, done <id> <text>, failed <id> <text>, pr <id> <title> --file <path>. Text can be --file <path>.");
mkdirSync(jobs, { recursive: true });
mkdirSync(listeners, { recursive: true });
const again = (model, name) => 'node "' + process.argv[1] + '" wait ' + (model + " " + name).trim();
const seen = (model) => {
  writeFileSync(join(listeners, model), "");
  writeFileSync(join(listeners, model + "@" + encodeURIComponent(chat)), "");
};
// CodeDen touches a waiting message every second; an untouched one was left by a closed CodeDen.
const fresh = (path) => { try { return Date.now() - statSync(path).mtimeMs < 60_000; } catch { return false; } };
const read = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };

const LISTEN = " Listen again: run this with your shell tool and background: true, then end your turn: ";
// The app's own lock file: a wait that outlived its app must not take a message nobody will read.
const lock = process.env.CODEDEN_FREECODE_LOCK ?? (process.platform === "win32" && process.env.APPDATA ? join(process.env.APPDATA, "freecode-desktop", "lockfile") : "");
const opened = () => { try { return statSync(lock).birthtimeMs; } catch { return 0; } };
const app = opened();

function show(job) {
  console.log("MESSAGE " + job.id + "\\nFolder: " + job.cwd + (job.branch ? "\\nBranch: " + job.branch : ""));
  if (job.instructions) console.log("\\n--- project instructions\\n" + job.instructions);
  if (job.history.length) console.log("\\n--- earlier in this chat");
  for (const m of job.history) console.log("\\n[" + m.role + "]\\n" + m.text);
  console.log("\\n--- the user's message\\n" + job.text);
}

if (command === "wait") {
  const until = Date.now() + Number(process.env.CODEDEN_FREECODE_WAIT_MS ?? 12 * 3_600_000);
  for (;;) {
    if (app && opened() !== app) process.exit(0);
    seen(first);
    const files = readdirSync(jobs);
    const open = files.filter((f) => f.endsWith(".work.json")).map((f) => read(join(jobs, f))).find((j) => j?.model === first && (j.by ?? "") === chat);
    if (open) { show(open); process.exit(0); }
    const waiting = files.filter((f) => f.endsWith(".new.json") && fresh(join(jobs, f))).map((f) => read(join(jobs, f)))
      .filter((j) => j?.model === first).sort((a, b) => a.at - b.at);
    for (const job of waiting) {
      try { renameSync(join(jobs, job.id + ".new.json"), join(jobs, job.id + ".work.json")); } catch { continue; }
      writeFileSync(join(jobs, job.id + ".work.json"), JSON.stringify({ ...job, by: chat }));
      show(job);
      process.exit(0);
    }
    if (Date.now() >= until) break;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  console.log("NO MESSAGE YET." + LISTEN + again(first, chat));
} else if (command === "say" || command === "done" || command === "failed") {
  const work = join(jobs, first + ".work.json");
  const job = existsSync(work) ? read(work) : null;
  if (!job) { console.log("STOPPED"); process.exit(0); }
  seen(job.model);
  const text = (rest[0] === "--file" ? readFileSync(rest[1] ?? stop("Give the file path."), "utf8") : rest.join(" ")).trim();
  if (!text) stop("Give the text to send.");
  appendFileSync(join(jobs, first + ".log"), JSON.stringify({ type: command, text }) + "\\n");
  if (command !== "say") renameSync(work, join(jobs, first + ".done.json"));
  console.log(command === "say" ? "SENT" : "SENT." + LISTEN + again(job.model, job.by ?? ""));
} else if (command === "pr") {
  const work = join(jobs, first + ".work.json");
  const job = existsSync(work) ? read(work) : null;
  if (!job) { console.log("STOPPED"); process.exit(0); }
  seen(job.model);
  const title = (rest[0] ?? "").trim();
  if (!title || title === "--file") stop('Give a title: pr <id> "title" --file <description file>');
  const text = (rest[1] === "--file" ? readFileSync(rest[2] ?? stop("Give the file path."), "utf8") : rest.slice(1).join(" ")).trim();
  const result = join(jobs, first + ".pr");
  rmSync(result, { force: true });
  appendFileSync(join(jobs, first + ".log"), JSON.stringify({ type: "pr", title, text }) + "\\n");
  const until = Date.now() + 4 * 60_000;
  while (!existsSync(result)) {
    if (!existsSync(work)) { console.log("STOPPED"); process.exit(0); }
    if (Date.now() >= until) stop("CodeDen didn't answer. Say in your report that no pull request was opened.");
    seen(job.model);
    await new Promise((r) => setTimeout(r, 1_000));
  }
  console.log(readFileSync(result, "utf8"));
} else stop("Unknown command " + command);
`;

/** Put the skill where freecode reads personal skills, rewriting it only when it changed. */
export async function installFreecodeSkill(freecodeHome: string): Promise<string> {
  const dir = join(freecodeHome, "skills", FREECODE_SKILL);
  await mkdir(dir, { recursive: true });
  for (const [name, text] of [
    ["SKILL.md", SKILL_MD],
    ["codeden.mjs", HELPER],
  ] as const) {
    const path = join(dir, name);
    if ((await readFile(path, "utf8").catch(() => null)) !== text) await writeFile(path, text);
  }
  return join(dir, "codeden.mjs");
}
