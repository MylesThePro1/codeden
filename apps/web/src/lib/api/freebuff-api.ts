import type { Fetcher } from "./http";

export interface FreebuffMessage {
  role: string | null;
  text: string;
  createdAt: string | null;
}

export interface FreebuffChatSummary {
  id: string;
  title: string | null;
  project: string | null;
  lastActivity: string | null;
  messageCount: number;
}

export interface FreebuffProjectChats {
  name: string;
  chats: FreebuffChatSummary[];
  error?: string;
}

export interface FreebuffChatsResponse {
  projects: FreebuffProjectChats[];
  refreshedAt: string;
}

export interface FreebuffChatDetail {
  id: string;
  title: string | null;
  project: string | null;
  lastActivity: string | null;
  messages: FreebuffMessage[];
}

export interface WriteFreebuffTaskInput {
  title: string;
  goal: string;
  filesToRead?: string[];
  steps?: string[];
  checks?: string[];
  done?: string;
  issueNumber?: number;
}

export interface WriteFreebuffTaskResponse {
  name: string;
  path: string;
  labelled: boolean;
  labelReason?: string;
}

export interface FreebuffTaskFile {
  name: string;
  path: string;
  status: "open" | "done";
  title: string;
  content: string;
}

export interface FreebuffTasksResponse {
  tasks: FreebuffTaskFile[];
}

export interface FreebuffApi {
  chats(): Promise<FreebuffChatsResponse>;
  chat(projectName: string, threadId: string): Promise<FreebuffChatDetail>;
  tasks(projectId: string): Promise<FreebuffTasksResponse>;
  writeTask(projectId: string, input: WriteFreebuffTaskInput): Promise<WriteFreebuffTaskResponse>;
}

function asRecord(v: unknown): Record<string, unknown> {
  return (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
}

function parseSummary(v: unknown): FreebuffChatSummary {
  const r = asRecord(v);
  return {
    id: String(r.id ?? ""),
    title: r.title == null ? null : String(r.title),
    project: r.project == null ? null : String(r.project),
    lastActivity: r.lastActivity == null ? null : String(r.lastActivity),
    messageCount: Number(r.messageCount ?? 0),
  };
}

function parseProject(v: unknown): FreebuffProjectChats {
  const r = asRecord(v);
  const chats = Array.isArray(r.chats) ? r.chats.map(parseSummary) : [];
  return {
    name: String(r.name ?? ""),
    chats,
    error: r.error == null ? undefined : String(r.error),
  };
}

function parseChats(v: unknown): FreebuffChatsResponse {
  const r = asRecord(v);
  const projects = Array.isArray(r.projects) ? r.projects.map(parseProject) : [];
  return { projects, refreshedAt: String(r.refreshedAt ?? "") };
}

function parseMessage(v: unknown): FreebuffMessage {
  const r = asRecord(v);
  return {
    role: r.role == null ? null : String(r.role),
    text: String(r.text ?? ""),
    createdAt: r.createdAt == null ? null : String(r.createdAt),
  };
}

function parseChat(v: unknown): FreebuffChatDetail {
  const r = asRecord(v);
  const messages = Array.isArray(r.messages) ? r.messages.map(parseMessage) : [];
  return {
    id: String(r.id ?? ""),
    title: r.title == null ? null : String(r.title),
    project: r.project == null ? null : String(r.project),
    lastActivity: r.lastActivity == null ? null : String(r.lastActivity),
    messages,
  };
}

function parseTask(v: unknown): FreebuffTaskFile {
  const r = asRecord(v);
  return {
    name: String(r.name ?? ""),
    path: String(r.path ?? ""),
    status: r.status === "done" ? "done" : "open",
    title: String(r.title ?? ""),
    content: String(r.content ?? ""),
  };
}

function parseTasks(v: unknown): FreebuffTasksResponse {
  const r = asRecord(v);
  const tasks = Array.isArray(r.tasks) ? r.tasks.map(parseTask) : [];
  return { tasks };
}

function parseWrite(v: unknown): WriteFreebuffTaskResponse {
  const r = asRecord(v);
  return {
    name: String(r.name ?? ""),
    path: String(r.path ?? ""),
    labelled: Boolean(r.labelled),
    labelReason: r.labelReason == null ? undefined : String(r.labelReason),
  };
}

export function httpFreebuffApi(http: Fetcher): FreebuffApi {
  return {
    chats: () => http.get("/freebuff/chats", parseChats),
    chat: (projectName, threadId) =>
      http.get(
        `/freebuff/chats/${encodeURIComponent(projectName)}/${encodeURIComponent(threadId)}`,
        parseChat,
      ),
    tasks: (projectId) =>
      http.get(`/freebuff/projects/${encodeURIComponent(projectId)}/tasks`, (v) => {
        const r = asRecord(v);
        return parseTasks(r.tasks ? { tasks: r.tasks } : v);
      }),
    writeTask: (projectId, input) =>
      http.post(`/freebuff/projects/${encodeURIComponent(projectId)}/tasks`, input, parseWrite),
  };
}

export function mockFreebuffApi(): FreebuffApi {
  return {
    chats: async () => ({ projects: [], refreshedAt: new Date().toISOString() }),
    chat: async () => ({ id: "", title: null, project: null, lastActivity: null, messages: [] }),
    tasks: async () => ({ tasks: [] }),
    writeTask: async () => ({ name: "task.md", path: "", labelled: false }),
  };
}
