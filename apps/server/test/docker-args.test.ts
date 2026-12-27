import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type SandboxSpec, sandboxRefFor } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  buildArgs,
  execLinkArgs,
  gitIdentityArgs,
  imageLabelsArgs,
  inspectStateArgs,
  listArgs,
  removeArgs,
  runArgs,
  startArgs,
  stopArgs,
  versionArgs,
  volumeCreateArgs,
  volumeRemoveArgs,
} from "../src/execution/docker/args";

/**
 * Remote runners phase 4a (#309, `docs/remote-runners.md` §5.2): every `docker` command the
 * Docker backend runs, built and parsed without Docker.
 */

const ref = sandboxRefFor("codeden-3f2a1b4c-9d8e7f");
const spec: SandboxSpec = {
  recordId: "3f2a1b4c-9d8e7f",
  sessionId: "3f2a1b4c-0000-4000-8000-000000000001",
  projectId: "p-1",
  image: "codeden-runner:0.7.2",
  cpus: 2,
  memoryMb: 4096,
  fake: true,
};

describe("provision", () => {
  it("runs the runner hardened: --init, non-root, limits, labels, its volume only", () => {
    const args = runArgs(ref, spec, "inst01", "0.7.2");
    const flag = (name: string) => args[args.indexOf(name) + 1];
    expect(args.slice(0, 3)).toEqual(["run", "--detach", "--init"]);
    expect(flag("--name")).toBe(ref.container);
    expect(flag("--user")).toBe("1000:1000");
    expect(flag("--cpus")).toBe("2");
    expect(flag("--memory")).toBe("4096m");
    expect(flag("--pids-limit")).toBe("1024");
    expect(flag("--cap-drop")).toBe("ALL");
    expect(flag("--security-opt")).toBe("no-new-privileges");
    expect(flag("--restart")).toBe("unless-stopped");
    expect(flag("--mount")).toBe(`type=volume,source=${ref.volume},target=/data`);
    for (const label of [
      `codeden.session=${spec.sessionId}`,
      "codeden.project=p-1",
      "codeden.version=0.7.2",
      "codeden.install=inst01",
    ]) {
      expect(args).toContain(label);
    }
    expect(args.slice(args.indexOf("codeden-runner:0.7.2"))).toEqual([
      "codeden-runner:0.7.2",
      "codeden-runner",
      "--home",
      "/data",
      "--backend",
      "docker",
      "--no-builtin",
      "--fake",
    ]);
    // No environment, host folder, published port or privileges.
    for (const banned of [
      "-e",
      "--env",
      "--env-file",
      "-v",
      "--volume",
      "-p",
      "--publish",
      "--privileged",
      "--network=host",
    ]) {
      expect(args, banned).not.toContain(banned);
    }
    expect(args.filter((a) => a.startsWith("type=bind"))).toEqual([]);
    expect(runArgs(ref, { ...spec, fake: false }, "inst01", "0.7.2")).not.toContain("--fake");
  });
});

describe("no secret in any docker argument or the image", () => {
  it("keeps tokens out of every argument list and the Dockerfile", () => {
    // What a server holds while it makes a sandbox: none of it may reach Docker.
    const secrets = ["ghs_SENTINEL_github_token_9f3a", "f".repeat(64), "sk-ant-SENTINEL"];
    const all = [
      versionArgs(),
      imageLabelsArgs(spec.image),
      buildArgs({ image: spec.image, context: "/tmp/ctx", version: "0.7.2", build: "ab12" }),
      volumeCreateArgs(ref, spec, "inst01", "0.7.2"),
      runArgs(ref, spec, "inst01", "0.7.2"),
      execLinkArgs(ref),
      gitIdentityArgs(ref, "name", "Dev"),
      startArgs(ref),
      stopArgs(ref),
      removeArgs(ref),
      volumeRemoveArgs(ref),
      inspectStateArgs(ref),
      listArgs("inst01"),
    ];
    const text = JSON.stringify(all);
    for (const secret of secrets) expect(text).not.toContain(secret);
    // No environment variable is set on a container or an exec, at all.
    for (const args of all) {
      expect(args.filter((a) => a === "-e" || a.startsWith("--env"))).toEqual([]);
    }
    const dockerfile = readFileSync(
      join(import.meta.dirname, "../../cli/docker/Dockerfile"),
      "utf8",
    );
    // No build argument or environment variable a secret could be passed in through.
    expect(dockerfile).not.toMatch(/^\s*(ENV|ARG)\s/im);
    expect(dockerfile).not.toMatch(/--mount=type=secret|GH_TOKEN|GITHUB_TOKEN|API_KEY/);
    expect(dockerfile).toMatch(/^USER node$/m);
  });
});
