---
section: added
---

- **Minecraft server toolchain guidance and detection.** Settings > Minecraft toolchain now detects each project's JDK, Gradle wrapper, `plugin.yml` api-version, server directory markers and Docker with bounded, cached probes, and reports a structured verdict (`gradle-jdk25`, `gradle-other-jdk` or `unavailable`) with named reasons. A `./gradlew` check resolves to the platform wrapper (`.\\gradlew.bat` on Windows) and fails fast with a clear message when the JDK is older than the Java major the build declares. `docs/minecraft-toolchain.md` documents the Paper/Purpur/Folia/Velocity stack, the fixed plugin set and load order, project-code patterns for custom systems, the config hierarchy, JVM flags parameterized by cores and allocation (6-core/12GB worked example), spark profiling, Docker/Actions deploy, Pterodactyl hosting and Client API deploy-cycle guidance, Mineflayer autonomous testing, resource packs and security.
