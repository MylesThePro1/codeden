import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type AndroidGradleProbe,
  type AndroidProjectProbe,
  type AndroidSdkProbe,
  type AndroidSigningProbe,
  parseGradleDistribution,
} from "@codeden/contracts";

/** Files read for a Gradle/Android project, in reading order. */
export const GRADLE_FILES = [
  "gradlew",
  "gradlew.bat",
  "gradle/wrapper/gradle-wrapper.properties",
  "settings.gradle",
  "settings.gradle.kts",
  "build.gradle",
  "build.gradle.kts",
  "gradle/libs.versions.toml",
];

export function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** The body of a `name { ... }` block, by brace depth (best effort, guidance only). */
function gradleBlockBody(text: string, block: string): string | null {
  const start = new RegExp(`\\b${block}\\s*\\{`).exec(text);
  if (!start) return null;
  const bodyStart = start.index + start[0].length;
  let depth = 1;
  for (let i = bodyStart; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") depth -= 1;
    if (depth === 0) return text.slice(bodyStart, i);
  }
  return text.slice(bodyStart);
}

/** `name` blocks in a Gradle file's body, best effort (guidance only, never a build input). */
export function gradleBlockNames(text: string, block: string): string[] {
  const body = gradleBlockBody(text, block);
  if (body === null) return [];
  const names = [
    ...body.matchAll(
      /(?:create|register|getByName|maybeCreate)\(\s*["']([\w-]+)["']|^\s*["']?([\w-]+)["']?\s*\{/gm,
    ),
  ]
    .map((m) => m[1] ?? m[2])
    .filter((n): n is string => Boolean(n));
  return [...new Set(names)];
}

/** The first number set for `key` (`compileSdk = 36`), or null. */
function gradleNumber(text: string, key: string): number | null {
  const m = new RegExp(`\\b${key}(?:Version)?\\s*=?\\s*(\\d+)`).exec(text);
  return m?.[1] ? Number(m[1]) : null;
}

/** The AGP version a build declares, from build files or the version catalog. */
function agpVersion(texts: string[]): string | null {
  for (const text of texts) {
    const direct =
      /com\.android\.(?:application|library|tools\.build)[\w.-]*["']?\s*(?:version\s*)?["']([\d.]+)/.exec(
        text,
      );
    if (direct?.[1]) return direct[1];
    const catalog = /\bagp\s*=\s*["']([\d.]+)["']/.exec(text);
    if (catalog?.[1]) return catalog[1];
  }
  return null;
}

/** Module folders a settings file includes (`include(":app", ":wear")`), bounded. */
export function gradleModules(settings: string | null, max = 12): string[] {
  if (!settings) return [];
  const names: string[] = [];
  for (const line of settings.split(/\r?\n/)) {
    if (!/^\s*include\b/.test(line)) continue;
    for (const quoted of line.matchAll(/["']([^"']+)["']/g)) {
      const name = (quoted[1] ?? "").replace(/^:/, "").replace(/:/g, "/");
      if (name) names.push(name);
    }
  }
  return [...new Set(names)].slice(0, max);
}

/** The Gradle side of a project, read from its files (never by running the wrapper). */
export function probeAndroidGradle(dir: string): AndroidGradleProbe {
  const files = GRADLE_FILES.filter((file) => isFile(join(dir, file)));
  const settingsFile = files.find((f) => f.startsWith("settings.gradle"));
  const settings = settingsFile ? readText(join(dir, settingsFile)) : null;
  const modules = gradleModules(settings);
  const moduleFiles = modules.flatMap((module) =>
    ["build.gradle.kts", "build.gradle"].map((f) => `${module}/${f}`),
  );
  const allFiles = [
    ...GRADLE_FILES.filter(
      (f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"),
    ),
    ...moduleFiles,
  ];
  const texts = allFiles.map((f) => readText(join(dir, f))).filter((t): t is string => t !== null);
  const wrapperProperties = files.includes("gradle/wrapper/gradle-wrapper.properties")
    ? readText(join(dir, "gradle/wrapper/gradle-wrapper.properties"))
    : null;
  const joined = texts.join("\n");
  return {
    wrapper: files.some((file) => file.startsWith("gradlew")),
    files: [...files, ...moduleFiles.filter((f) => isFile(join(dir, f)))],
    modules,
    version: wrapperProperties ? parseGradleDistribution(wrapperProperties) : null,
    flavors: gradleBlockNames(joined, "productFlavors"),
    buildTypes: gradleBlockNames(joined, "buildTypes"),
    agpVersion: agpVersion(texts),
    compileSdk: gradleNumber(joined, "compileSdk"),
    targetSdk: gradleNumber(joined, "targetSdk"),
  };
}

export function emptyAndroidGradle(): AndroidGradleProbe {
  return {
    wrapper: false,
    files: [],
    modules: [],
    version: null,
    flavors: [],
    buildTypes: [],
    agpVersion: null,
    compileSdk: null,
    targetSdk: null,
  };
}

/** Android project markers read from files (the app-dependency guidance is presence only). */
export function probeAndroidProject(dir: string, gradle: AndroidGradleProbe): AndroidProjectProbe {
  const roots = [".", ...gradle.modules];
  const manifests = roots
    .map((root) => `${root === "." ? "" : `${root}/`}src/main/AndroidManifest.xml`)
    .filter((path) => isFile(join(dir, path)));
  const manifest = manifests[0] ?? null;
  const texts = gradle.files
    .filter((f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"))
    .map((f) => readText(join(dir, f)))
    .filter((t): t is string => t !== null);
  const joined = texts.join("\n");
  const manifestText = manifest ? (readText(join(dir, manifest)) ?? "") : "";
  return {
    manifest,
    androidPlugin: joined.includes("com.android.application")
      ? "application"
      : joined.includes("com.android.library")
        ? "library"
        : "none",
    compose: /androidx\.compose|org\.jetbrains\.compose|plugin\.compose/.test(joined),
    googleServices: roots.some((root) => isFile(join(dir, root, "google-services.json"))),
    localesConfig: roots.some((root) =>
      isFile(join(dir, root, "src", "main", "res", "xml", "locales_config.xml")),
    ),
    billing: /com\.android\.billingclient|billing-ktx/.test(joined),
    widget: /android\.appwidget|APPWIDGET_UPDATE/.test(manifestText),
    wear: gradle.modules.some((m) => /wear/i.test(m)) || /androidx\.wear|wearApp/.test(joined),
    auto: /androidx\.car\.app/.test(joined),
    tv: /LEANBACK_LAUNCHER/.test(manifestText),
  };
}

export function emptyAndroidProject(): AndroidProjectProbe {
  return {
    manifest: null,
    androidPlugin: "none",
    compose: false,
    googleServices: false,
    localesConfig: false,
    billing: false,
    widget: false,
    wear: false,
    auto: false,
    tv: false,
  };
}

/**
 * The signing reference only: an env var / Gradle property name or a literal keystore path
 * declared in the build files. Never a password, never the keystore's contents.
 */
export function probeAndroidSigning(
  dir: string,
  gradle: AndroidGradleProbe,
  sdk: AndroidSdkProbe,
  isWindows: boolean,
): AndroidSigningProbe {
  const files = gradle.files.filter(
    (f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"),
  );
  const text = files
    .map((f) => readText(join(dir, f)))
    .filter((t): t is string => t !== null)
    .join("\n");
  const envRef =
    /System\.getenv\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1] ??
    /findProperty\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1] ??
    /providers\.environmentVariable\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1];
  const storeFile =
    /storeFile\s*=?\s*(?:file\()?\s*["']([^"']+)["']/.exec(text)?.[1] ??
    /storeFile\s*=?\s*new File\(\s*["']([^"']+)["']/.exec(text)?.[1];
  const via = envRef ? "env" : storeFile ? "gradle" : "none";
  const apksigner = sdk.root
    ? sdk.buildTools.some((v) =>
        isFile(
          join(sdk.root as string, "build-tools", v, isWindows ? "apksigner.bat" : "apksigner"),
        ),
      )
    : false;
  return {
    configured: via !== "none",
    via,
    keystore: envRef ?? storeFile ?? null,
    apksigner,
  };
}

export function emptyAndroidSigning(): AndroidSigningProbe {
  return { configured: false, via: "none", keystore: null, apksigner: false };
}
