import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MinecraftSmokeConfig } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { runMinecraftSmoke } from "../src/workspace/minecraft-smoke";

/**
 * Real Paper smoke (#104): the only test that boots an actual server jar, and only when a person
 * asks for it. Skipped — with the reason in its name — unless CODEDEN_MINECRAFT_SMOKE=1; with
 * that set, a missing CODEDEN_MINECRAFT_JAR (or a path that is not there) fails loudly instead
 * of passing silently. Not part of `pnpm test` or CI: it runs with `pnpm test:slow`, e.g.
 *
 *   $env:CODEDEN_MINECRAFT_SMOKE=1; $env:CODEDEN_MINECRAFT_JAR="C:\path\to\paper.jar"; pnpm test:slow apps/runner/test/minecraft-smoke-live.test.ts
 *
 * Java: `java` on PATH by default (override with CODEDEN_MINECRAFT_JAVA).
 */

const LIVE = process.env.CODEDEN_MINECRAFT_SMOKE === "1";
const JAR = process.env.CODEDEN_MINECRAFT_JAR;
const JAVA = process.env.CODEDEN_MINECRAFT_JAVA ?? "java";
/** A real first boot (world generation included) is minutes, not seconds. */
const LIVE_TIMEOUT = 600_000;

let dir = "";
let supervisor = new ProcessSupervisor();

afterEach(async () => {
  await supervisor.killAll();
  supervisor = new ProcessSupervisor();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe.skipIf(!LIVE)(
  "real Paper smoke (skipped unless CODEDEN_MINECRAFT_SMOKE=1 and CODEDEN_MINECRAFT_JAR=<paper jar>)",
  () => {
    it("boots Paper to ready and stops it cleanly in an isolated run dir", {
      timeout: LIVE_TIMEOUT,
    }, async () => {
      expect(
        JAR,
        "CODEDEN_MINECRAFT_SMOKE=1 needs CODEDEN_MINECRAFT_JAR=<path to a Paper jar> (named skip becomes a loud failure when live mode is on)",
      ).toBeTruthy();
      expect(
        existsSync(JAR as string),
        `CODEDEN_MINECRAFT_JAR=${JAR} does not exist; point it at a real Paper jar`,
      ).toBe(true);

      dir = mkdtempSync(join(tmpdir(), "codeden-minecraft-live-"));
      copyFileSync(JAR as string, join(dir, basename(JAR as string)));

      const result = await runMinecraftSmoke({
        supervisor,
        cwd: dir,
        config: MinecraftSmokeConfig.parse({
          preset: "paper",
          jar: basename(JAR as string),
          java: JAVA,
          eula: true,
          heapMb: 1024,
        }),
        timeoutMs: 540_000,
      });
      expect(result.cancelled).toBe(false);
      expect(result.timedOut).toBe(false);
      expect(result.output, result.output).toContain("Done (");
      expect(result.output, result.output).toContain("Stopping");
      expect(result.exitCode).toBe(0);
      // The session tree itself stayed clean: no world/properties written beside the jar.
      expect(existsSync(join(dir, "world"))).toBe(false);
      expect(existsSync(join(dir, "server.properties"))).toBe(false);
    });
  },
);
