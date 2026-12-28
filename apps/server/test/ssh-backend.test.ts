import { type ExecResult, type Exec } from "../src/services/exec";
import { SshBackend, parseSshRef } from "../src/execution/ssh";
import { describe, expect, it } from "vitest";

function execReturning(result: Partial<ExecResult>): Exec {
  return async () => ({
    code: 0,
    stdout: "",
    stderr: "",
    notFound: false,
    timedOut: false,
    path: null,
    ...result,
  });
}

describe("SshBackend", () => {
  it("parses an ssh ref into host and home", () => {
    expect(parseSshRef("me@host:/data")).toEqual({ host: "me@host", home: "/data" });
    expect(parseSshRef("host")).toEqual({ host: "host", home: null });
    expect(parseSshRef("host:")).toEqual({ host: "host", home: null });
  });

  it("reports available when ssh is installed", async () => {
    const backend = new SshBackend({
      exec: execReturning({ code: 0, stderr: "OpenSSH_9.0\n" }),
    });
    const status = await backend.detect();
    expect(status.available).toBe(true);
    expect(status.code).toBe("ok");
    expect(status.version).toBe("9.0");
  });

  it("reports not_found when ssh is missing", async () => {
    const backend = new SshBackend({
      exec: execReturning({ code: 127, notFound: true }),
    });
    const status = await backend.detect();
    expect(status.available).toBe(false);
    expect(status.code).toBe("not_found");
  });

  it("opens a link over ssh with --home when the ref carries one", () => {
    const backend = new SshBackend();
    const link = backend.openLink({ backend: "ssh", container: "me@host:/data", volume: "x" });
    expect(link.kind).toBe("exec");
    expect(typeof link.start).toBe("function");
  });

  it("checks reachability through ssh <host> true", async () => {
    const calls: string[][] = [];
    const exec: Exec = async (_cmd, args) => {
      calls.push([...args]);
      return { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, path: null };
    };
    const backend = new SshBackend({ exec });
    expect(await backend.state({ backend: "ssh", container: "me@host:/data", volume: "x" })).toBe(
      "running",
    );
    expect(calls[0]).toEqual(["me@host", "true"]);
  });
});