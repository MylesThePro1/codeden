import { closeSync, ftruncateSync, mkdtempSync, openAsBlob, openSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentUpload } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { MAX_JSON_BODY_BYTES } from "../src/routes/api";
import { removeTree } from "./support/remove-tree";

const TOKEN = "b".repeat(64);
let home: string;
let server: RunningServer;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-upload-routes-"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const auth = { authorization: `Bearer ${TOKEN}` };

const upload = (name: string, body: RequestInit["body"], mediaType?: string) => {
  const query = new URLSearchParams({ name, ...(mediaType ? { mediaType } : {}) });
  return fetch(`${server.url}/api/artifacts/uploads?${query}`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/octet-stream" },
    body,
  });
};

const setLimit = (patch: { maxFileMb?: number; maxTotalMb?: number }) =>
  fetch(`${server.url}/api/settings`, {
    method: "PATCH",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ attachments: patch }),
  });

/** A file of `size` bytes that takes no room on disk: only its size is written. */
function sparse(path: string, size: number): void {
  const fd = openSync(path, "w");
  ftruncateSync(fd, size);
  closeSync(fd);
}

describe("POST /api/artifacts/uploads", () => {
  it("stages a file past 20 MB and follows the attachments.maxFileMb setting", async () => {
    expect((await setLimit({ maxFileMb: 100 })).status).toBe(200);
    const file = join(home, "capture.pcap");
    sparse(file, 21 * 1024 * 1024);
    const big = await openAsBlob(file);
    const res = await upload("capture.pcap", big, "application/vnd.tcpdump.pcap");
    expect(res.status).toBe(200);
    expect(AttachmentUpload.parse(await res.json())).toMatchObject({
      name: "capture.pcap",
      mediaType: "application/vnd.tcpdump.pcap",
      sizeBytes: big.size,
    });
    expect((await setLimit({ maxFileMb: 20 })).status).toBe(200);
    const refused = await upload("capture.pcap", await openAsBlob(file));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({
      error: {
        code: "attachment_too_large",
        message: "capture.pcap is larger than the 20 MB attachment limit",
      },
    });
    expect((await setLimit({ maxFileMb: 501 })).status).toBe(400);
    expect((await setLimit({ maxTotalMb: -1 })).status).toBe(400);
    // Only the accepted upload is staged.
    expect(
      readdirSync(join(home, "data", "uploads")).filter((f) => !f.endsWith(".json")),
    ).toHaveLength(1);
  });

  it("needs the install token", async () => {
    const res = await fetch(`${server.url}/api/artifacts/uploads?name=a.txt`, {
      method: "POST",
      body: new Uint8Array(1),
    });
    expect(res.status).toBe(401);
  });

  it("refuses JSON bodies past the API's limit before parsing them", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(120);
    const chunks = Math.floor(MAX_JSON_BODY_BYTES / chunk.length) + 1;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ >= chunks) return controller.close();
        controller.enqueue(chunk);
      },
    });
    const res = await fetch(`${server.url}/api/sessions`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "request_too_large" } });
  });
});
