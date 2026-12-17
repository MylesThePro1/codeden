import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  MINECRAFT_REQUIRED_JAVA,
  type MinecraftDockerProbe,
  type MinecraftGradleProbe,
  type MinecraftJavaProbe,
  type MinecraftPluginYmlProbe,
  type MinecraftServerDirProbe,
  type MinecraftToolchainReason,
  type MinecraftToolchainReport,
  parseExpectedJava,
  parseGradleDistribution,
  parseJavaVersion,
  parsePluginApiVersion,
} from "@codeden/contracts";
import type { Exec } from "../exec";

/** A bounded `java -version`: a hanging JDK never stalls the settings page. */
const JAVA_TIMEOUT_MS = 10_000;
/** A bounded `docker --version`. */
const DOCKER_TIMEOUT_MS = 5_000;

/** Marker files that make a folder look like (or hold) a Minecraft server. */
const SERVER_MARKERS = [
  "server.properties",
  "purpur.yml",
  "spigot.yml",
  "bukkit.yml",
  "config/paper-global.yml",
  "config/paper-world-defaults.yml",
];

/** Known plugin jars, matched by file-name prefix (case-insensitive) in `plugins/`. */
const KNOWN_PLUGINS = [
  "LuckPerms",
  "Vault",
  "ViaVersion",
  "Geyser",
  "Floodgate",
  "WorldGuard",
  "WorldEdit",
];

/** Where a plugin's descriptor usually lives, most specific first. */
const PLUGIN_YML_PATHS = [
  "src/main/resources/plugin.yml",
  "src/main/resources/paper-plugin.yml",
  "plugin.yml",
  "paper-plugin.yml",
];

/** The project fields detection needs (a `Project` satisfies it). */
export interface MinecraftProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface MinecraftToolchainDeps {
  exec: Exec;
  now?: () => number;
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The plugin names of known jars in a server's `plugins/` folder (none when it is absent).
 * PayNow's jars are matched by prefix and labelled by the component in their file name
 * (exact jar names vary by release, so they are not pinned).
 */
function knownPlugins(pluginsDir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(pluginsDir);
  } catch {
    return [];
  }
  return knownPluginNames(entries);
}

/** Known plugin names among `plugins/` entries, stable order (exported for tests). */
export function knownPluginNames(entries: string[]): string[] {
  const found: string[] = [];
  for (const known of KNOWN_PLUGINS) {
    const jar = entries.find(
      (name) =>
        name.toLowerCase().startsWith(known.toLowerCase()) && name.toLowerCase().endsWith(".jar"),
    );
    if (jar) found.push(known);
  }
  const jars = entries.filter(
    (name) => /^paynow/i.test(name) && name.toLowerCase().endsWith(".jar"),
  );
  if (jars.length === 0) return found;
  found.push("PayNow");
  if (jars.some((name) => /gui/i.test(name))) found.push("PayNow GUI");
  if (jars.some((name) => /velocity/i.test(name))) found.push("PayNow (Velocity)");
  return found;
}

/**
 * Bounded probes for the Minecraft toolchain: `java -version`, the Gradle wrapper, the plugin
 * descriptor, server-dir markers and `docker --version`. Nothing here downloads, polls or
 * launches anything; a missing tool is a reason in the report, never an error. Reports are
 * cached per project folder until a refresh is asked for.
 */
export class MinecraftToolchain {
  private readonly cache = new Map<string, MinecraftToolchainReport>();
  private readonly now: () => number;

  constructor(private readonly deps: MinecraftToolchainDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  async detect(
    project: MinecraftProjectRef,
    opts: { refresh?: boolean } = {},
  ): Promise<MinecraftToolchainReport> {
    const cached = this.cache.get(project.path);
    if (cached && !opts.refresh) return { ...cached, cached: true };
    const report = await this.probe(project);
    this.cache.set(project.path, report);
    return report;
  }

  /** Drop every cached report (a project moved, or the user changed their toolchain). */
  clear(): void {
    this.cache.clear();
  }

  private async probe(project: MinecraftProjectRef): Promise<MinecraftToolchainReport> {
    const dir = project.path;
    const reasons: MinecraftToolchainReason[] = [];
    const dirExists = isDir(dir);
    if (!dirExists) {
      reasons.push({ code: "project-dir-missing", detail: `no folder at ${dir}` });
    }

    const java = await this.probeJava();
    if (!java) reasons.push({ code: "jdk-not-found", detail: "no java on PATH or in JAVA_HOME" });
    else if (java.major === null) {
      reasons.push({ code: "jdk-unparseable", detail: "java -version printed no version" });
    }

    const buildFiles = dirExists
      ? ["build.gradle.kts", "build.gradle", "gradle.properties"]
          .map((file) => readText(join(dir, file)))
          .filter((text): text is string => text !== null)
      : [];
    const expectedJava = parseExpectedJava(buildFiles);

    const gradle = this.probeGradle(dir);
    const gradleProject = gradle.wrapper || buildFiles.length > 0;
    if (dirExists && !gradle.wrapper) {
      reasons.push({
        code: "gradle-wrapper-missing",
        detail: "no gradlew/gradlew.bat: the build depends on whatever Gradle is on PATH",
      });
    }

    const pluginYml = dirExists ? this.probePluginYml(dir) : null;
    if (dirExists && !pluginYml) {
      reasons.push({
        code: "plugin-yml-missing",
        detail: `no plugin.yml or paper-plugin.yml under ${dir}`,
      });
    }

    const serverDir = dirExists ? this.probeServerDir(dir) : null;
    if (dirExists && !serverDir) {
      reasons.push({ code: "server-dir-missing", detail: "no Paper/Purpur server markers" });
    }

    const docker = await this.probeDocker();
    if (!docker.installed) {
      reasons.push({
        code: "docker-not-found",
        detail: "docker is not installed; the compose deploy path is unavailable here",
      });
    }

    const javaMajor = java?.major ?? null;
    if (javaMajor !== null) {
      if (expectedJava !== null && javaMajor < expectedJava) {
        reasons.push({
          code: "jdk-older-than-expected",
          detail: `java ${javaMajor} is older than the Java ${expectedJava} this build declares`,
        });
      } else if (javaMajor < MINECRAFT_REQUIRED_JAVA) {
        reasons.push({
          code: "jdk-older-than-expected",
          detail: `java ${javaMajor} is older than Java ${MINECRAFT_REQUIRED_JAVA}, which Paper 26.1+ needs`,
        });
      }
    }

    const minecraftBuild =
      !gradleProject || !java || javaMajor === null
        ? "unavailable"
        : javaMajor >= MINECRAFT_REQUIRED_JAVA
          ? "gradle-jdk25"
          : "gradle-other-jdk";

    return {
      projectId: project.id,
      projectName: project.name,
      dir,
      minecraftBuild,
      reasons,
      java,
      expectedJava,
      gradle,
      pluginYml,
      serverDir,
      docker,
      checkedAt: this.now(),
      cached: false,
    };
  }

  private async probeJava(): Promise<MinecraftJavaProbe | null> {
    const result = await this.deps.exec("java", ["-version"], { timeoutMs: JAVA_TIMEOUT_MS });
    if (result.notFound) return null;
    return parseJavaVersion(`${result.stdout}\n${result.stderr}`);
  }

  private probeGradle(dir: string): MinecraftGradleProbe {
    const files = ["gradlew", "gradlew.bat", "gradle/wrapper/gradle-wrapper.properties"].filter(
      (file) => isFile(join(dir, file)),
    );
    const properties = files.includes("gradle/wrapper/gradle-wrapper.properties")
      ? readText(join(dir, "gradle/wrapper/gradle-wrapper.properties"))
      : null;
    return {
      wrapper: files.some((file) => file.startsWith("gradlew")),
      files,
      version: properties ? parseGradleDistribution(properties) : null,
    };
  }

  private probePluginYml(dir: string): MinecraftPluginYmlProbe | null {
    for (const path of PLUGIN_YML_PATHS) {
      const text = readText(join(dir, path));
      if (text !== null) return { path, apiVersion: parsePluginApiVersion(text) };
    }
    return null;
  }

  private probeServerDir(dir: string): MinecraftServerDirProbe | null {
    const markers = SERVER_MARKERS.filter((marker) => existsSync(join(dir, marker)));
    const plugins = knownPlugins(join(dir, "plugins"));
    if (markers.length === 0 && plugins.length === 0) return null;
    return { markers, plugins };
  }

  private async probeDocker(): Promise<MinecraftDockerProbe> {
    const result = await this.deps.exec("docker", ["--version"], { timeoutMs: DOCKER_TIMEOUT_MS });
    if (result.notFound || result.code !== 0) return { installed: false, version: null };
    return { installed: true, version: result.stdout.trim() || null };
  }
}
