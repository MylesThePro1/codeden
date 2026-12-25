import { Project, Settings } from "@codeden/contracts";
import { expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { Checkout } from "../src/services/preview/checkout";
import { FactoryPreviews } from "../src/services/preview/preview";

const ts = "2026-12-20T09:00:00.000Z";
const project = Project.parse({
  kind: "github",
  id: "p1",
  name: "CodeDen",
  slug: "codeden",
  path: "C:/work/codeden",
  defaultBranch: "main",
  defaultProvider: null,
  autonomy: null,
  autonomyMode: "software_factory",
  timezone: null,
  createdAt: ts,
  updatedAt: ts,
  archivedAt: null,
  github: {
    owner: "acme",
    repo: "codeden",
    remoteUrl: "git@github.com:acme/codeden.git",
    defaultBranch: "main",
  },
});

const ok = (stdout = ""): ExecResult => ({
  code: 0,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: null,
});

/** A clean project checkout that could fast-forward from old-sha to new-sha. */
function harness(factory: Settings["factory"]) {
  const commands: string[][] = [];
  const exec: Exec = async (_command, args) => {
    const gitArgs = args.slice(4);
    commands.push(gitArgs);
    const [op, ...rest] = gitArgs;
    if (op === "remote") return ok("git@github.com:acme/codeden.git");
    if (op === "rev-parse" && rest[0] === "--verify") return ok("new-sha");
    if (op === "rev-parse" && rest[0] === "HEAD") return ok("old-sha");
    if (op === "rev-parse" && rest.includes("@{upstream}")) return ok("refs/remotes/origin/main");
    if (op === "rev-parse" && rest[0] === "--absolute-git-dir")
      return ok("C:/does-not-exist-git-dir");
    if (op === "symbolic-ref") return ok("refs/heads/main");
    return ok();
  };
  const previews = new FactoryPreviews(
    { get: () => project },
    new Checkout("home", exec),
    () => factory,
  );
  return { previews, commands };
}

it("runs no git command for a merge while the app preview is off", async () => {
  const { previews, commands } = harness(Settings.parse({}).factory);
  await previews.merged(project.id);
  await previews.close();
  expect(commands).toEqual([]);
});

it("follows a merge in the preview copy but leaves the checkout alone by default", async () => {
  const { previews, commands } = harness(Settings.parse({ factory: { appPreview: true } }).factory);
  await previews.merged(project.id);
  await previews.close();
  expect(commands.some((args) => args[0] === "fetch")).toBe(true);
  expect(commands.some((args) => args[0] === "merge")).toBe(false);
});

it("fast-forwards the checkout when checkout follow is on", async () => {
  const { previews, commands } = harness(
    Settings.parse({ factory: { appPreview: true, checkoutFollows: true } }).factory,
  );
  await previews.merged(project.id);
  await previews.close();
  expect(commands).toContainEqual([
    "merge",
    "--ff-only",
    "--no-autostash",
    "--no-overwrite-ignore",
    "new-sha",
  ]);
});

it("refuses to prepare, start or refresh while off, and still stops", async () => {
  const { previews } = harness(Settings.parse({}).factory);
  for (const request of [
    { action: "prepare" },
    { action: "start", planId: "plan" },
    { action: "refresh" },
  ] as const) {
    await expect(previews.act(project.id, request)).rejects.toMatchObject({
      code: "preview_off",
    });
  }
  await expect(previews.act(project.id, { action: "stop" })).resolves.toMatchObject({
    phase: "idle",
  });
  await previews.close();
});
