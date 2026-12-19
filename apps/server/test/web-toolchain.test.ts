import { join } from "node:path";
import type { WebToolchainReport, WebToolchainStageId } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { execPrefix, type WebProjectRef, WebToolchain } from "../src/services/toolchains/web";

const FIXTURES = join(import.meta.dirname, "fixtures", "web-toolchain");

function project(folder: string): WebProjectRef {
  return { id: "p1", name: folder, path: join(FIXTURES, folder) };
}

function tool(): WebToolchain {
  return new WebToolchain({ now: () => 1_000 });
}

function stage(report: WebToolchainReport, id: WebToolchainStageId) {
  return report.stages.find((s) => s.id === id);
}

describe("web toolchain detection", () => {
  it("reads a full Next.js app: scripts, runners, axe guard and deploy target", async () => {
    const report = await tool().detect(project("next-app"));
    expect(report.state).toBe("ready");
    expect(report.framework).toEqual({
      id: "next",
      evidence: ["package.json (next)", "next.config.ts"],
    });
    expect(report.packageManager).toBe("pnpm");
    for (const id of ["dev", "build", "test", "lint", "typecheck", "e2e"]) {
      expect(stage(report, id as WebToolchainStageId)?.state).toBe("configured");
    }
    expect(stage(report, "dev")?.command).toBe("pnpm run dev");
    expect(stage(report, "test")?.runner).toBe("vitest");
    expect(stage(report, "accessibility")).toMatchObject({
      state: "configured",
      command: "pnpm run e2e",
      runner: "axe (playwright)",
    });
    expect(report.deployTargets).toEqual(["vercel"]);
    expect(report.reasons).toEqual([]);
    expect(report.designToCode).toMatchObject({
      state: "not-configured",
      reason: "mcp-config-missing",
    });
    expect(report.designTokens.state).toBe("none");
    expect(report.libraries).toEqual([]);
    expect(report.cached).toBe(false);
    expect(report.checkedAt).toBe(1_000);
  });

  it("infers SvelteKit's Vite commands and names what is missing", async () => {
    const report = await tool().detect(project("sveltekit-app"));
    // SvelteKit depends on Svelte, so the meta-framework must win.
    expect(report.framework.id).toBe("sveltekit");
    expect(report.packageManager).toBe("npm");
    expect(stage(report, "dev")).toMatchObject({ state: "inferred", command: "npx vite dev" });
    expect(stage(report, "build")).toMatchObject({ state: "inferred", command: "npx vite build" });
    expect(stage(report, "test")?.state).toBe("missing");
    expect(report.state).toBe("partial");
    expect(report.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(["test-missing", "e2e-runner-missing", "accessibility-guard-missing"]),
    );
  });

  it("runs the Angular CLI through yarn and keeps a configured test script", async () => {
    const report = await tool().detect(project("angular-app"));
    expect(report.framework.id).toBe("angular");
    expect(report.packageManager).toBe("yarn");
    expect(stage(report, "dev")).toMatchObject({ state: "inferred", command: "yarn ng serve" });
    expect(stage(report, "build")).toMatchObject({ state: "inferred", command: "yarn ng build" });
    expect(stage(report, "test")).toMatchObject({
      state: "configured",
      command: "yarn run test",
    });
  });

  it("names a Figma stdio server as not configured", async () => {
    const report = await tool().detect(project("mcp-stdio"));
    expect(report.designToCode).toMatchObject({
      tool: "figma",
      state: "not-configured",
      reason: "figma-server-not-http",
      codeConnect: false,
    });
    expect(report.designTokens.state).toBe("none");
  });

  it("reads design-to-code wiring, DTCG tokens and the library layers", async () => {
    const report = await tool().detect(project("design-app"));
    expect(report.designToCode).toMatchObject({
      tool: "figma",
      state: "configured",
      reason: null,
      codeConnect: true,
    });
    expect(report.designToCode.evidence).toEqual([
      ".mcp.json (figma: http https://mcp.figma.com/mcp)",
    ]);
    expect(report.designTokens).toMatchObject({ state: "build", styleDictionary: true });
    expect(report.designTokens.files.sort()).toEqual(["tokens/base.json", "tokens/dark.json"]);
    expect(report.libraries.map((l) => `${l.category}:${l.name}`)).toEqual([
      "animation:motion",
      "3d:three",
      "charts:recharts",
      "forms:react-hook-form",
      "forms:zod",
      "typography:@fontsource-variable/geist",
      "icons:lucide-react",
      "images:sharp",
      "state:@tanstack/react-query",
      "state:zustand",
      "data:@trpc/server",
      "data:drizzle-orm",
    ]);
  });

  it("keeps a manifest with only a test script at partial", async () => {
    const report = await tool().detect(project("plain"));
    expect(report.state).toBe("partial");
    expect(report.framework).toEqual({ id: "none", evidence: [] });
    expect(stage(report, "test")?.state).toBe("configured");
    expect(stage(report, "dev")?.state).toBe("missing");
    expect(report.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(["framework-not-detected", "dev-server-missing", "build-missing"]),
    );
  });

  it("reports an invalid manifest as unavailable without throwing", async () => {
    const report = await tool().detect(project("broken"));
    expect(report.state).toBe("unavailable");
    expect(report.packageManager).toBeNull();
    expect(report.reasons.map((r) => r.code)).toContain("package-json-invalid");
  });

  it("reports a missing project folder without throwing", async () => {
    const report = await tool().detect(project("does-not-exist"));
    expect(report.state).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(["project-dir-missing", "package-json-missing"]),
    );
  });

  it("caches per project folder until a refresh is asked for", async () => {
    const detection = tool();
    expect((await detection.detect(project("next-app"))).cached).toBe(false);
    expect((await detection.detect(project("next-app"))).cached).toBe(true);
    expect((await detection.detect(project("next-app"), { refresh: true })).cached).toBe(false);
  });

  it("names the package manager's exec form", () => {
    expect(execPrefix("pnpm")).toBe("pnpm exec");
    expect(execPrefix("npm")).toBe("npx");
    expect(execPrefix("yarn")).toBe("yarn");
    expect(execPrefix("bun")).toBe("bunx");
  });
});
