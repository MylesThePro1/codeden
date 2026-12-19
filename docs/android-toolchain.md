# Android app toolchain

How CodeDen works with an Android app project on Windows, Linux or macOS without
Android Studio: what it detects itself, what it only guides you through, what is planned,
and what it cannot do yet and why.

This document is the contract. CodeDen ships no Android tool, SDK, emulator image or
store SDK. Detection is bounded and read-only: it runs version commands and reads project
files, and it never downloads, installs, launches an emulator, generates a keystore or
calls a store API. Builds and tests run as ordinary commands through the session command
rails (`checks` in `.codeden/project.json`), so the output streams like any other command.

**Verified on 2026-12-18** against the primary sources named in each row
(developer.android.com, official repositories). Anything that could not be checked is
marked **unverified** and is not presented as fact.

## The matrix

Host columns are `win32` (Windows), `linux` and `darwin` (macOS). Status values:

- **supported** - CodeDen does it in this slice (detection, docs, Settings guidance), or
  the existing command rails run it once the user's tools exist.
- **external** - the tool or service does it; CodeDen documents the workflow and gets out
  of the way. Not a CodeDen feature.
- **planned** - designed, not in this slice.
- **unavailable** - blocked; the blocker is named.

| # | Stage | win32 | linux | darwin | What CodeDen does / the blocker |
|---|---|---|---|---|---|
| 1 | JDK detection (`java -version`, JDK 17+ for AGP 9.x) | supported | supported | supported | Bounded probe, parsed major, cached per project. Reasons name a missing or too-old JDK. |
| 2 | Android CLI (`android`) detection | supported | supported | supported | Bounded `android -V`. The CLI is Google's agent-first entry point and covers the lifecycle (`android sdk`, `create`, `build`, `install`, `run`, `emulator`, `profiler`, `analyze`, `signals`, `info`, `update`, `init`). Presence only; CodeDen never installs it. |
| 3 | `sdkmanager`/`avdmanager` fallback | supported | supported | supported | Probed only when the Android CLI is absent. `sdkmanager` is deprecated upstream in favour of `android sdk`; `avdmanager` still creates AVDs. |
| 4 | `adb` detection | supported | supported | supported | Bounded `adb version`; `platform-tools/adb` under the SDK root is found too. |
| 5 | SDK root, platform and build-tools presence | supported | supported | supported | Reads `ANDROID_HOME`/`ANDROID_SDK_ROOT` or the project's `local.properties` `sdk.dir`, then lists `platforms/android-*`, `build-tools/*` and `platform-tools`. Read-only. |
| 6 | Project discovery (Gradle wrapper, manifest, Android plugin) | supported | supported | supported | Detects `gradlew`/`gradlew.bat`, wrapper properties, `settings.gradle(.kts)`, `AndroidManifest.xml` and `com.android.application`/`library`; reports the pinned Gradle distribution. |
| 7 | Flavors and variants | supported (read) | supported (read) | supported (read) | Reads `productFlavors`/`flavorDimensions`/`buildTypes` names from Gradle files for guidance. CodeDen does not edit them. |
| 8 | Build (`assembleDebug`, `bundleRelease`) | external | external | external | Runs through the session checks rails (`./gradlew :app:assembleDebug`). Gradle downloads the distribution/dependencies itself; CodeDen never does. |
| 9 | Low-level build tools (`aapt2`, `d8`, `zipalign`, `apksigner`) | external (doc only) | external (doc only) | external (doc only) | Documented as what AGP invokes; CodeDen does not call them in this slice. |
| 10 | Lint (`lintDebug`) | external | external | external | Documented check entry; runs via the rails. |
| 11 | JVM tests (JUnit, Robolectric) | external | external | external | `./gradlew testDebugUnitTest`; Robolectric runs on the JVM, no device. |
| 12 | Instrumented tests (Espresso, Compose Test, UI Automator) | external | external | external | `connectedDebugAndroidTest` needs a running device/emulator the user started; CodeDen does not start one. |
| 13 | Maestro / Appium | external runner | external runner | external runner | Documented as separately installed runners; CodeDen detects nothing and bundles nothing. |
| 14 | AVD acceleration | supported (probe, WHPX) | supported (probe, KVM) | supported (probe, Hypervisor.framework) | `emulator -accel-check` when the emulator exists; AEHD is sunset 2026-12-31. CodeDen never starts the emulator. |
| 15 | Genymotion / Waydroid | external | external (Waydroid: Linux only) | external | Presence-only documentation. Waydroid is a Linux container; it cannot run on Windows/macOS. |
| 16 | Device deploy (`adb devices`, install, run) | external | external | external | Bounded `adb devices` probe in detection (5 s); deploy commands go through the rails, e.g. `adb install -r app-debug.apk`, `adb shell am start -n pkg/.MainActivity`. |
| 17 | Logcat capture | external | external | external | Documented bounded form: `adb logcat -d -t 500` (dump, last 500 lines) or a filtered `logcat -d *:E`. CodeDen does not stream logcat forever. |
| 18 | Signing (`apksigner`/`jarsigner` verify) | supported (detect) | supported (detect) | supported (detect) | Detection reports whether a keystore reference (env var/Gradle property or path) is configured and whether `apksigner` exists; verification is the documented command. **CodeDen never generates, reads passwords for, or stores keystores.** |
| 19 | R8 full mode + Configuration Analyzer | supported (doc/check) | supported | supported | Full mode is the AGP 8.0+ default; the analyzer task is `./gradlew :app:analyzeReleaseR8Config` on AGP 9.3+. Documented as a check; no store mandate was found. |
| 20 | Profiling (Perfetto, simpleperf) | external | external | external | Presence documented; `android profiler` in Android CLI can capture traces. CodeDen does not bundle profilers. |
| 21 | Android Performance Analyzer (APA) | external | **unverified** | external | APA exists (v1.0.0 downloads for Windows and macOS on the official page); no Linux download was listed at check time. It is Google's profiler, not a CodeDen feature. |
| 22 | Security scan (jadx, Apktool, Androguard) | supported (detect) | supported (detect) | supported (detect) | Bounded `--version` probes, presence only. All three are Apache-2.0. CodeDen may invoke an installed copy; it never downloads one. |
| 23 | Frida, Objection, MobSF | external only | external only | external only | Never bundled. Frida is **wxWindows Library Licence 3.1** (not GPL); Objection and MobSF are GPL-3.0. |
| 24 | Androguard MCP | external MCP candidate | external MCP candidate | external MCP candidate | Documented as an MCP server the user installs through CodeDen's existing MCP rails. Not bundled, no credentials. |
| 25 | Accessibility (ATF, Compose checks) | external (Gradle test) | external | external | ATF (accessibility-test-framework) runs inside Espresso/Robolectric tests; documented, not bundled. |
| 26 | Push (FCM HTTP v1) | external (app guidance) | external | external | App-level SDK and server-side HTTP v1; the legacy server-key API shut down from 2024-07-22. CodeDen ships no push SDK. |
| 27 | Crash/APM, analytics, feature flags, IAP, OTA, i18n, BaaS | external (app guidance) | external | external | Detection is project-file presence for the markers it reads (`google-services.json`, `locales_config.xml`, a Play Billing dependency). OTA, flags, analytics and BaaS configs are documented only. CodeDen never bundles an SDK or calls a backend. |
| 28 | Google Play distribution | external (release step) | external | external | Documented with the Play Developer API (androidpublisher v3). Service-account secrets go through CodeDen's existing secret patterns only. |
| 29 | Samsung Galaxy Store distribution | external (release step) | external | external | Documented with the Galaxy Store Developer API (Content Publish API). |
| 30 | Huawei AppGallery distribution | external (release step) | external | external | Documented with the AGC Publishing API. |
| 31 | Amazon Appstore | external (web console) | external | external | **Android-phone Appstore discontinued 2025-08-20**; it remains for Fire TV and Fire Tablet. No phone submission remains. |
| 32 | F-Droid distribution | external (git push) | external | external | Metadata lives in `fdroiddata`; submission is a merge request. F-Droid builds from source. |
| 33 | Beta tracks | external | external | external | Internal/closed/open testing tracks are Play Console or API (`edits.tracks`) work; documented, not automated. |
| 34 | CI parity templates | external (doc examples) | external | external | GitHub Actions examples with `actions/setup-java`, `android-actions/setup-android`, `ReactiveCircus/android-emulator-runner` and upload actions, as documentation only. |
| 35 | Cross-platform builds (Compose MP, Flutter, RN, MAUI) | external | external | external | Command mapping table; detected by project markers, built by each framework's own CLI. |
| 36 | Widgets, Wear, Auto, TV targets | supported (module read) | supported (module read) | supported (module read) | Detected from Gradle module names/plugins (`com.android.application`, `wearApp`, `androidx.car`, TV launcher intent) for guidance. |
| 37 | Compliance (Play Data Safety, pre-launch report) | external (doc) | external | external | Documented checklists; CodeDen does not fill forms or upload builds in this slice. |
| 38 | Keystore handling | unavailable by design | unavailable by design | unavailable by design | CodeDen never creates, reads the password of, or stores a keystore. It only notes that one is configured by the project's own env/Gradle properties. |

## Verified versions (2026-12-18)

Checked against primary sources. "Latest" moves: re-check before copying into a build.

| Thing | Verified value | Source |
|---|---|---|
| Android Gradle Plugin (AGP) | **9.6** is the newest release-notes line checked (9.3 July 2026, 9.4 September 2026, 9.5 October 2026) | developer.android.com/build/releases/agp-9-6-0-release-notes |
| AGP requirements | **JDK 17** minimum and default; Gradle **9.9.3** minimum and default; SDK Build Tools **37.0.0**; max API level **37** | same page, Compatibility table |
| R8 full mode | Default since **AGP 8.0** (`android.enableR8.fullMode` defaults to `true`) | AGP 8.0 release notes; developer.android.com/topic/performance/app-optimization/full-mode |
| R8 Configuration Analyzer | Standalone task `./gradlew :app:analyzeReleaseR8Config`, **AGP 9.3.0+** | developer.android.com/topic/performance/app-optimization/r8-configuration-analyzer |
| Play target API | From **2026-08-31**: new apps and updates must target **API 36** (Android 16); existing apps must target **API 35** to stay available. Wear OS/Automotive have their own lower exceptions (exact levels **unverified**) | developer.android.com/google/play/requirements/target-sdk; support.google.com/googleplay/android-developer/answer/11926878 |
| Android CLI | Exists: `android` with `sdk`, `create`, `build`, `install`, `run`, `emulator`, `profiler`, `analyze`, `signals`, `info`, `update`, `init`; `-V/--version`, `--sdk`, `--no-metrics` | developer.android.com/tools/agents/android-cli |
| `sdkmanager` | **Deprecated** upstream; the Android CLI's `android sdk [install\|list\|update\|remove]` replaces it | developer.android.com/tools/sdkmanager |
| Emulator VM acceleration | **WHPX** on Windows, **KVM** on Linux, **Hypervisor.framework** on macOS; check with `emulator -accel-check`; AEHD driver sunsets **2026-12-31**; HAXM is gone | developer.android.com/studio/run/emulator-acceleration |
| Android Performance Analyzer (APA) | Exists: **v1.0.0-stable-spin2** downloads for Windows and macOS; Linux download not listed at check time | developer.android.com/android-performance-analyzer |
| FCM | Legacy HTTP/XMPP APIs deprecated 2023-06-20, shutdown began **2024-07-22**; use **HTTP v1** | firebase.google.com/docs/cloud-messaging/migrate-v1 |
| Play Developer API | **androidpublisher v3** REST API (edits, bundles/apks upload, tracks, reviews, monetization) | developers.google.com/android-publisher/api-ref/rest |
| Samsung Galaxy Store Developer API | Content Publish API, `https://devapi.samsungapps.com/seller/...`, bearer access token + `service-account-id` | developer.samsung.com/galaxy-store/galaxy-store-developer-api |
| Huawei AGC Publishing API | Connect API at `https://connect-api.cloud.huawei.com/api/publish/v2/...` | developer.huawei.com AGC Connect API docs |
| Amazon Appstore | Android-phone Appstore **discontinued 2025-08-20**; remains on Fire TV, Fire Tablet and Fire TV built-in products | developer.amazon.com release notes; Amazon's 2025 announcement |
| F-Droid submission | Metadata in the `fdroiddata` git repo, submitted as a merge request; the F-Droid build server builds from source | f-droid.org Submitting to F-Droid Quick Start Guide |
| Accessibility Test Framework (ATF) | `com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework`, master `build.gradle` shows **4.1.1** | github.com/google/Accessibility-Test-Framework-for-Android |
| Frida licence | **wxWindows Library Licence 3.1** | github.com/frida/frida `COPYING` |
| MobSF licence | **GPL-3.0** | MobSF/Mobile-Security-Framework-MobSF `LICENSE` |

## Brief claims that did not check out

The brief's numbers were treated as claims, not facts:

- **"GPL tools Frida/Objection/MobSF"** - Frida is **wxWindows Library Licence 3.1**, not
  GPL. Objection and MobSF are GPL-3.0. All three stay external and unbundled either way.
- **Amazon Appstore "web-console-only"** - there is no Android-phone Appstore left to
  submit to: Amazon discontinued it on **2025-08-20**. Only Fire TV/Fire Tablet
  submissions remain, through Amazon's web console.
- **The `android` CLI** - confirmed to exist (Android CLI, agent-first). It is not the old
  deprecated `android` script from SDK Tools; that one was removed years ago. Do not
  confuse them.
- **APA** - confirmed to exist as Android Performance Analyzer. It is not Android Studio's
  old "Android Profiler" name; it is the new profiler that powers Studio's system trace
  viewer and the Android CLI's `android profiler`.
- **`sdkmanager` as the primary SDK path** - it is deprecated upstream; `android sdk` is
  the current path, with `sdkmanager` kept as a fallback detection.
- **"R8 mandate"** - what is verified is that R8 full mode is AGP's default since 8.0 and
  that the Configuration Analyzer exists from AGP 9.3. No Play or other store policy
  mandating a specific R8 configuration was found: **unverified** as a mandate.

## 1. Detection

`AndroidToolchain` (server, `apps/server/src/services/toolchains/android.ts`) probes a
project folder on demand and caches its report until refreshed. It returns:

```ts
{ androidBuild: "android-cli" | "gradle-wrapper" | "unavailable", reasons: [...] }
```

plus what each bounded probe saw: `java`, `androidCli`, `sdkManager`/`avdManager`, `sdk`,
`adb` (with devices), `emulator` (with acceleration), `gradle` (wrapper + distribution +
variants), `project` (manifest, flavors, i18n, push config), `signing` (a reference only) and
`suggestedChecks`.

The verdict: a committed Gradle wrapper (or Gradle build files) makes it
`gradle-wrapper`, because that pins the build; with no wrapper the installed Android CLI
makes it `android-cli`; otherwise `unavailable`. A JDK older than 17 always makes it
`unavailable`.

The probes are:

- `java -version` (stderr on most JDKs), parsed to a major version. AGP 9.x requires
  **JDK 17**; an older JDK makes the build unavailable and is named.
- `android -V` (the Android CLI), else `sdkmanager --version` and `avdmanager` presence.
- `adb version`, then `adb devices` only when adb exists, with a short timeout. A hanging
  adb server never stalls Settings.
- `emulator -accel-check` only when the emulator exists; the expected hypervisor is
  per host (WHPX/KVM/Hypervisor.framework).
- File reads: `gradlew`/`gradlew.bat`, wrapper properties, `settings.gradle(.kts)`,
  `build.gradle(.kts)`, `AndroidManifest.xml`, `local.properties`, `gradle/libs.versions.toml`,
  `google-services.json`, `res/xml/locales_config.xml`.

Nothing polls, downloads or launches. `ANDROID_HOME`/`ANDROID_SDK_ROOT` are read for the
SDK root; `local.properties`' `sdk.dir` is used when the env is unset. `local.properties`
is frequently git-ignored and machine-specific, so it is only read, never written.

Probe timeouts are fixed ceilings (local constants, commented with the #175 load-aware
policy): a JVM version check is the slowest at 10 s, SDK/adb helpers 5 s, emulator
acceleration 10 s. A probe returns as soon as its command does; a timeout is a named
reason, never an exception.

## 2. Project scaffold and discovery

Detected markers: a Gradle wrapper (`gradlew`, `gradlew.bat`,
`gradle/wrapper/gradle-wrapper.properties`), `settings.gradle(.kts)`, root and module
`build.gradle(.kts)`, `AndroidManifest.xml`, and the `com.android.application` /
`com.android.library` plugin ids. Flavor and build-type names are read for guidance:

```kotlin
android {
  flavorDimensions += "tier"
  productFlavors { create("free"); create("pro") }
}
```

CodeDen does not scaffold Android projects itself in this slice. The Android CLI does
(`android create`), and Android Studio's templates remain the GUI path. Any scaffold the
agent writes is ordinary project code in your repository.

## 3. Build, lint and tests

The command rails already run anything: `.codeden/project.json` (see `docs/reference.md`)
takes a `checks` array of shell commands with optional timeouts. No schema change was
needed for Android. A typical set:

```json
{
  "checks": [
    { "command": "./gradlew :app:assembleDebug", "timeoutSec": 1800 },
    { "command": "./gradlew :app:lintDebug", "timeoutSec": 1800 },
    { "command": "./gradlew :app:testDebugUnitTest", "timeoutSec": 1800 }
  ]
}
```

On Windows the wrapper is `gradlew.bat` (the detection report suggests the right one for
the host). Gradle downloads its distribution and dependencies on first run; that is
Gradle's job, under your control, not CodeDen's. Output streams to the session like any
check.

What runs where:

- **JVM tests**: `testDebugUnitTest` runs JUnit and Robolectric on the host JVM.
- **Instrumented tests**: `connectedDebugAndroidTest` needs a device or emulator that is
  already running (Espresso, Compose Test, UI Automator). CodeDen does not start one.
- **Maestro / Appium**: separate runners you install; document them as `checks` only if
  they are already on the machine.
- **Lint**: `lintDebug` writes `app/build/reports/lint-results-debug.html`/`.xml`.

`aapt2`, `d8`, `zipalign` and `apksigner` are what AGP invokes under the hood. This slice
documents them only; do not hand-roll the pipeline unless you are debugging AGP.

## 4. Emulators and devices

Hardware acceleration is a host hypervisor:

| Host | Expected | Probe | Notes |
|---|---|---|---|
| Windows | WHPX | `emulator -accel-check` | AEHD sunsets 2026-12-31; HAXM is gone. Enable "Windows Hypervisor Platform". |
| Linux | KVM | `emulator -accel-check` / `/dev/kvm` | Requires KVM permissions. Waydroid is a Linux-only option. |
| macOS | Hypervisor.framework | `emulator -accel-check` | HAXM is not available since macOS 11. |

Genymotion is a commercial external emulator on all three hosts. Waydroid runs only on
Linux. CodeDen detects none of them beyond documentation and never starts an AVD.

Device deploy through the rails:

```
adb devices            # bounded probe in detection; run by hand for deploy
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.example/.MainActivity
adb logcat -d -t 500    # dump, never an endless stream
```

## 5. Signing

CodeDen never generates a keystore, never reads its password and never stores it. A
release build references a keystore through your own Gradle properties or environment:

```kotlin
signingConfigs {
  create("release") {
    storeFile = file(System.getenv("ANDROID_KEYSTORE_PATH") ?: "keystore.jks")
    storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
    keyAlias = System.getenv("ANDROID_KEY_ALIAS")
    keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
  }
}
```

Verify with the SDK tools, not by trusting the file name:

```
apksigner verify --print-certs app-release.apk
jarsigner -verify -verbose -certs app-release.apk
```

Keep the keystore and passwords out of the repository and out of transcripts. CodeDen's
existing secret handling (`docs/security.md`) applies.

### Hardening

- Set `android:allowBackup` deliberately (false, or data-extraction rules) and
  `android:usesCleartextTraffic="false"` with a network security config.
- Give every exported component an explicit `android:exported`, and remove components
  that do not need to be exported.
- Keep secrets out of `BuildConfig` generated from checked-in files; read them from the
  environment or CodeDen's secret storage at release time.
- Play Integrity (the SafetyNet successor) and root/tamper checks are app code and an
  external Google service; CodeDen documents them and ships none of it.
- R8 with a minimal keep-rule set is part of hardening, not just size (next section).

## 6. R8 and release shrinking

- **Full mode** has been the default since AGP 8.0. Check that
  `android.enableR8.fullMode=false` is not in `gradle.properties`.
- **Configuration Analyzer** (AGP 9.3+):
  `./gradlew :app:analyzeReleaseR8Config`. It ranks keep rules by impact and writes a
  report; add it as a check when you iterate on keep rules.
- Keep the `proguard-rules.pro` next to the module and check `mapping.txt` from release
  builds for deobfuscation (it is a build artifact, treat it as private).

No store policy mandating a particular R8 setting was found; the brief's "R8 mandate" is
**unverified** as a policy. The verified part is AGP's default and the analyzer task.

## 7. Profiling

- **APA (Android Performance Analyzer)**: Google's profiler, downloadable for Windows and
  macOS (v1.0.0-stable-spin2). It powers Android Studio's system trace viewer and the
  Android CLI's `android profiler`. Not bundled, no Linux download listed.
- **Perfetto**: `adb shell perfetto` / the Perfetto UI; capture a trace, pull it with
  `adb pull /data/misc/perfetto-traces/...`.
- **simpleperf**: `./simpleperf` under `platform-tools` or the NDK; on-device sampling.

CodeDen detects none of these in this slice beyond documenting them; the Android CLI's
`android profiler` is the agent-friendly capture path.

## 8. Security scanning

Presence detection only, and invocation only when the user already installed the tool:

| Tool | Licence | Role |
|---|---|---|
| jadx | Apache-2.0 | Decompile APK/DEX to Java for review |
| Apktool | Apache-2.0 | Decode resources and manifest |
| Androguard | Apache-2.0 | Python analysis, manifest and permissions |
| Frida | wxWindows 3.1 | Dynamic instrumentation (external, never bundled) |
| Objection | GPL-3.0 | Frida-based runtime exploration (external, never bundled) |
| MobSF | GPL-3.0 | Static/dynamic analysis (external, never bundled) |
| Ghidra | Apache-2.0 | Native reverse engineering (external) |

An Androguard MCP server is a reasonable external MCP candidate: install it yourself and
register it through CodeDen's MCP settings. CodeDen bundles no security tool and ships no
credentials.

## 9. App dependencies: push, crash/APM, analytics, flags, IAP, OTA, i18n, BaaS

These are app-level decisions, not CodeDen features. Detection is project-file presence
only; nothing is bundled and no backend is called.

| Area | What detection looks at | Guidance |
|---|---|---|
| Push | `google-services.json`, `firebase-messaging` dependency | FCM HTTP v1 (service account) on the server; legacy server keys are gone. APNs is iOS-only; Android push is FCM. |
| Crash/APM | Firebase Crashlytics, Sentry, Datadog dependencies | Wire the SDK in the app; CodeDen reads nothing from the backend. `android signals` (Android CLI) investigates Crashlytics issues if you use it. |
| Analytics/flags | `analytics`, `remoteconfig`, LaunchDarkly, Statsig dependencies | App owns consent and keys. |
| IAP | `com.android.billingclient`, Play Billing | Server-side verification is your backend's job. |
| OTA/updates | `expo-updates`, `com.google.android.play:app-update`, Microsoft CodePush | Play In-App Updates is the Android-native path. |
| i18n | `res/xml/locales_config.xml`, `res/values-*` | `generateLocaleConfig` (AGP 8.1+) generates the locale config from resources; per-app language settings need it. |
| BaaS | `firebase.json`, `supabase/`, `amplify/`, `google-services.json` | Document the chosen backend; CodeDen never authenticates to it. |

## 10. Store distribution

Release steps are documented, not automated. Credentials go through the existing secret
patterns (environment or CodeDen's secret storage), never into the repository or a
transcript.

- **Google Play**: Play Console for the first upload, then the **Play Developer API**
  (`androidpublisher v3`): create an edit, upload the bundle, set the track, commit.
  Service-account JSON is a secret. Beta tracks are `edits.tracks` on internal/closed/open.
- **Samsung Galaxy Store**: Seller Portal for setup, then the **Galaxy Store Developer
  API** (Content Publish API) with a bearer token and `service-account-id`.
- **Huawei AppGallery**: AppGallery Connect for setup, then the **AGC Publishing API**
  (`connect-api.cloud.huawei.com/api/publish/v2`). Client credentials are secrets.
- **Amazon**: the Android-phone Appstore is discontinued (2025-08-20). Fire TV/Tablet apps
  go through Amazon's web console; no phone submission remains.
- **F-Droid**: the app must be free software. Fork `fdroiddata`, add
  `metadata/<applicationId>.yml`, and open a merge request. F-Droid's build server builds
  from source; no credentials are pushed from here.

## 11. CI parity templates

Documentation examples only; CodeDen does not run these for you.

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: "17" }
      - uses: android-actions/setup-android@v3
      - run: ./gradlew :app:assembleDebug :app:testDebugUnitTest
      - uses: actions/upload-artifact@v4
        with: { name: app-debug, path: app/build/outputs/apk/debug/ }
  instrumented:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: "17" }
      - uses: android-actions/setup-android@v3
      - uses: ReactiveCircus/android-emulator-runner@v2
        with: { api-level: 36, script: ./gradlew connectedDebugAndroidTest }
```

Versions of the actions themselves move; check their repositories before copying.

## 12. Cross-platform builds

| Framework | Project marker | Build command |
|---|---|---|
| Compose Multiplatform | `org.jetbrains.compose` plugin, `composeApp/` | `./gradlew :composeApp:assembleDebug` |
| Flutter | `pubspec.yaml`, `flutter` | `flutter build apk` / `flutter test` |
| React Native | `react-native` dependency, `metro.config.js` | `npx react-native run-android` / `npx jest` |
| .NET MAUI | `*.csproj` with `UseMaui` | `dotnet build -f net9.0-android` |

Each framework owns its Android build; CodeDen's Android detection reads the same Gradle
markers underneath.

## 13. Widgets, Wear, Auto and TV

Detected from Gradle modules and manifests for guidance:

- **Widgets**: `appwidget-provider` XML and `android.appwidget` receivers.
- **Wear OS**: a `wearApp` module, `com.google.android.wearable` metadata.
- **Android Auto**: `androidx.car.app` dependency, `CarAppService` in the manifest.
- **Android TV**: `LEANBACK_LAUNCHER` intent filter, `android.hardware.touchscreen` not
  required.

CodeDen reports the modules it finds; it does not build or run per-form-factor targets
beyond what the project's own Gradle tasks do.

## 14. Compliance

- **Play Data Safety** form: declare collection/sharing per SDK; the form is in Play
  Console, not something CodeDen fills.
- **Pre-launch report**: Play runs it on your uploaded build; read the results there.
- **Target API**: from 2026-08-31 new apps/updates must target API 36; existing apps API 35
  (see the verified table).
- **Permissions**: the manifest and the Data Safety form must agree; detection reads the
  manifest only.

## 15. What CodeDen never does here

- Never installs a JDK, Android SDK, build-tools, emulator image, Gradle or any Android
  tool. It shows what is missing and links to guidance.
- Never downloads a dependency, wrapper distribution or APK.
- Never launches an emulator or a long-running device server.
- Never generates a keystore, reads a keystore password, or stores a keystore.
- Never calls a store API or creates a developer account.
- Never bundles Frida, Objection, MobSF, jadx, Apktool, Androguard, Ghidra or any other
  security tool.
