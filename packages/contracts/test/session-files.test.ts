import { describe, expect, it } from "vitest";
import {
  SessionFileContent,
  SessionFileList,
  WriteSessionFileRequest,
  WriteSessionFileResponse,
} from "../src/session-files";

describe("session files", () => {
  it("round-trips the file list and a text file", () => {
    const list = SessionFileList.parse({
      root: "/wt",
      entries: [{ path: "src/index.ts", kind: "file", sizeBytes: 12 }],
      truncated: false,
    });
    expect(SessionFileList.parse(JSON.parse(JSON.stringify(list)))).toEqual(list);

    const file = SessionFileContent.parse({
      path: "src/index.ts",
      content: "const x = 1;\n",
      sizeBytes: 13,
      binary: false,
      truncated: false,
    });
    expect(SessionFileContent.parse(JSON.parse(JSON.stringify(file)))).toEqual(file);
  });

  it("round-trips a save request and response, and caps the content", () => {
    const req = WriteSessionFileRequest.parse({
      path: "src/index.ts",
      content: "const x = 2;\n",
    });
    expect(WriteSessionFileRequest.parse(JSON.parse(JSON.stringify(req)))).toEqual(req);
    expect(WriteSessionFileRequest.safeParse({ path: "a.txt", content: "" }).success).toBe(true);
    expect(
      WriteSessionFileRequest.safeParse({ path: "a.txt", content: "x".repeat(1024 * 1024 + 1) })
        .success,
    ).toBe(false);
    expect(WriteSessionFileRequest.safeParse({ content: "x" }).success).toBe(false);

    const res = WriteSessionFileResponse.parse({ path: "src/index.ts", sizeBytes: 13 });
    expect(WriteSessionFileResponse.parse(JSON.parse(JSON.stringify(res)))).toEqual(res);
  });
});
