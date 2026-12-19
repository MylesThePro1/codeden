import { z } from "zod";

/**
 * The Java major Paper 26.1+ (and Velocity 4.4+) requires. Older Paper lines ran on 21,
 * so the report compares against what a project declares rather than assuming this.
 */
export const MINECRAFT_REQUIRED_JAVA = 25;

/**
 * The combined verdict of a Minecraft toolchain probe:
 * - `gradle-jdk25`: a Gradle plugin project and a Java 25+ JDK to build it;
 * - `gradle-other-jdk`: a Gradle plugin project, but the detected JDK is older than the
 *   major the build declares (Paper 26.x needs 25);
 * - `unavailable`: no Gradle project, or no JDK at all.
 */
export const MinecraftBuildState = z.enum(["gradle-jdk25", "gradle-other-jdk", "unavailable"]);
export type MinecraftBuildState = z.infer<typeof MinecraftBuildState>;

/**
 * A named finding behind a report's verdict, with a human detail. Codes are stable so the
 * UI and tests can switch on them; details carry versions and paths.
 */
export const MinecraftToolchainReasonCode = z.enum([
  "project-dir-missing",
  "jdk-not-found",
  "jdk-unparseable",
  "jdk-older-than-expected",
  "gradle-wrapper-missing",
  "plugin-yml-missing",
  "server-dir-missing",
  "docker-not-found",
]);
export type MinecraftToolchainReasonCode = z.infer<typeof MinecraftToolchainReasonCode>;

export const MinecraftToolchainReason = z.object({
  code: MinecraftToolchainReasonCode,
  /** One line, e.g. `java 21.0.2 is older than the Java 25 this build declares`. */
  detail: z.string().min(1).max(500),
});
export type MinecraftToolchainReason = z.infer<typeof MinecraftToolchainReason>;

/** The JVM found for a project: PATH's `java` (or `JAVA_HOME`'s), as `java -version` printed it. */
export const MinecraftJavaProbe = z.object({
  /** Major version (`25`), or null when the output could not be parsed. */
  major: z.int().nullable(),
  /** Full version (`25.0.3`), or null. */
  version: z.string().nullable(),
  /** Runtime name as printed (`OpenJDK 64-Bit Server VM`), or null. */
  vendor: z.string().nullable(),
});
export type MinecraftJavaProbe = z.infer<typeof MinecraftJavaProbe>;

/** The Gradle wrapper a project commits (`gradlew`, `gradlew.bat`, wrapper properties). */
export const MinecraftGradleProbe = z.object({
  /** Whether any wrapper file exists. */
  wrapper: z.boolean(),
  /** The wrapper files found, relative to the project folder. */
  files: z.array(z.string()),
  /** The distribution version pinned in `gradle-wrapper.properties`, when readable. */
  version: z.string().nullable(),
});
export type MinecraftGradleProbe = z.infer<typeof MinecraftGradleProbe>;

/** A plugin's `plugin.yml`/`paper-plugin.yml`, as detection read it. */
export const MinecraftPluginYmlProbe = z.object({
  /** Path relative to the project folder. */
  path: z.string(),
  /** Its `api-version` (`26.3`), or null when absent (a legacy plugin). */
  apiVersion: z.string().nullable(),
});
export type MinecraftPluginYmlProbe = z.infer<typeof MinecraftPluginYmlProbe>;

/** Markers that a folder is (or holds) a Minecraft server directory. */
export const MinecraftServerDirProbe = z.object({
  /** The marker files found, relative to the project folder. */
  markers: z.array(z.string()),
  /** Known plugin jars in `plugins/`, by plugin name (file name without `.jar`). */
  plugins: z.array(z.string()),
});
export type MinecraftServerDirProbe = z.infer<typeof MinecraftServerDirProbe>;

/** Whether a container runtime is available for the Docker/compose deploy path. */
export const MinecraftDockerProbe = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
});
export type MinecraftDockerProbe = z.infer<typeof MinecraftDockerProbe>;

/**
 * One project's Minecraft toolchain report: the brief's structured capability
 * (`minecraftBuild` + `reasons`) plus what each bounded probe saw. Probes never download,
 * poll or launch anything, and the report is cached per project folder until refreshed.
 */
export const MinecraftToolchainReport = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** The project folder that was probed. */
  dir: z.string(),
  minecraftBuild: MinecraftBuildState,
  reasons: z.array(MinecraftToolchainReason),
  /** The detected `java`, or null when none was found. */
  java: MinecraftJavaProbe.nullable(),
  /** The Java major the build declares (`JavaLanguageVersion.of(...)`, compatibility), if any. */
  expectedJava: z.int().nullable(),
  gradle: MinecraftGradleProbe,
  pluginYml: MinecraftPluginYmlProbe.nullable(),
  serverDir: MinecraftServerDirProbe.nullable(),
  docker: MinecraftDockerProbe,
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the cache rather than fresh probes. */
  cached: z.boolean(),
});
export type MinecraftToolchainReport = z.infer<typeof MinecraftToolchainReport>;

/** `GET /api/toolchain/minecraft`: one report per project (or the one asked for). */
export const MinecraftToolchainResponse = z.object({
  reports: z.array(MinecraftToolchainReport),
});
export type MinecraftToolchainResponse = z.infer<typeof MinecraftToolchainResponse>;

/**
 * Parse `java -version` output (stderr on most JDKs; callers pass both streams) into the
 * major, full version and runtime line. `1.8.0_402` is Java 8, `25.0.3` is Java 25.
 * Shared by the server's detection and the runner's pre-build gate.
 */
export function parseJavaVersion(output: string): MinecraftJavaProbe | null {
  const match = /version\s+"?([^"\s]+)"?/i.exec(output);
  if (!match?.[1]) return null;
  const version = match[1];
  const parts = version.split(/[._+-]/);
  const major = parts[0] === "1" ? Number(parts[1]) : Number(parts[0]);
  if (!Number.isInteger(major) || major <= 0) return null;
  const vm = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /\bVM\b/.test(line));
  return { major, version, vendor: vm ?? null };
}

/** The Java major a build declares in its Gradle files (null when it declares none). */
export function parseExpectedJava(files: string[]): number | null {
  const patterns = [
    /JavaLanguageVersion\.of\(\s*(\d+)\s*\)/,
    /(?:source|target)Compatibility\s*(?:=|\.set\()\s*(?:JavaVersion\.VERSION_)?["']?(\d+)/,
    /jvmToolchain\(\s*(\d+)\s*\)/,
  ];
  for (const text of files) {
    for (const pattern of patterns) {
      const major = Number(pattern.exec(text)?.[1]);
      if (Number.isInteger(major) && major > 0) return major;
    }
  }
  return null;
}

/** A plugin descriptor's `api-version`, or null when it has none (a legacy plugin). */
export function parsePluginApiVersion(yml: string): string | null {
  return /^\s*api-version\s*:\s*["']?([^"'#\s]+)/m.exec(yml)?.[1] ?? null;
}

/** The Gradle distribution a wrapper pins, from `gradle-wrapper.properties`. */
export function parseGradleDistribution(properties: string): string | null {
  return (
    /distributionUrl=.*?gradle-([\d.]+(?:-[\w.]+)?)-(?:bin|all)\.zip/.exec(properties)?.[1] ?? null
  );
}
