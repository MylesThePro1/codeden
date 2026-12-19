import type { Exec, ExecResult } from "../../src/services/exec";

/**
 * A scripted Gitea server and `tea` CLI for the Gitea forge tests (§9 Forges): routes answer
 * `METHOD /api/v1/path` with a status and a body, every request is recorded, and `tea` lists one
 * login and hands out its token through `tea login helper get`.
 */

export const SERVER = "https://git.example.com";
export const TOKEN = "tea-token-1";

export interface Recorded {
  method: string;
  url: URL;
  authorization: string | null;
  body: unknown;
}

type Answer = { status?: number; body?: unknown; text?: string };
type Handler = (req: Recorded) => Answer | Promise<Answer>;

export function fakeGitea() {
  const routes = new Map<string, Handler>();
  const requests: Recorded[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const req: Recorded = {
      method: init?.method ?? "GET",
      url,
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(req);
    const key = `${req.method} ${url.pathname}`;
    const handler = routes.get(key);
    if (!handler)
      return new Response(JSON.stringify({ message: `no route ${key}` }), { status: 404 });
    const answer = await handler(req);
    const payload = answer.text ?? (answer.body === undefined ? "" : JSON.stringify(answer.body));
    return new Response(payload, { status: answer.status ?? 200 });
  }) as typeof globalThis.fetch;
  return {
    fetch,
    requests,
    /** Answer `METHOD /path` (relative to `/api/v1`). */
    on(method: string, path: string, handler: Handler | Answer) {
      routes.set(
        `${method} /api/v1${path}`,
        typeof handler === "function" ? handler : () => handler,
      );
    },
  };
}

const ok = (stdout: string): ExecResult => ({
  code: 0,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: "/usr/bin/tea",
});

const NOT_FOUND: ExecResult = {
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: null,
};

/** A `tea` with one login for `SERVER`; `tokens` are handed out in turn (the last one repeats). */
export function fakeTea(tokens: string[] = [TOKEN]) {
  const calls: Array<{ args: string[]; input?: string }> = [];
  let next = 0;
  const exec: Exec = async (command, args, opts) => {
    calls.push({ args, input: opts?.input });
    if (command !== "tea") return NOT_FOUND;
    if (args[0] === "login" && args[1] === "list") {
      return ok(
        JSON.stringify([
          { name: "work", url: `${SERVER}/`, ssh_host: "", user: "ana", default: "true" },
        ]),
      );
    }
    if (args.join(" ") === "login helper get --login work") {
      const token = tokens[Math.min(next++, tokens.length - 1)];
      return ok(`protocol=https\nhost=git.example.com\nusername=ana\npassword=${token}\n`);
    }
    return { ...ok(""), code: 1 };
  };
  return { exec, calls };
}
