import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LinuxProjectSignal } from "@codeden/contracts";

/** Project markers detection reads, and the packaging tool each one needs. */
export const PROJECT_MARKERS: {
  path: string;
  packaging?: { format: string; tool: string };
}[] = [
  { path: "CMakeLists.txt" },
  { path: "meson.build" },
  { path: "Makefile" },
  { path: "Cargo.toml" },
  { path: "go.mod" },
  { path: "flake.nix" },
  { path: "Dockerfile" },
  { path: "compose.yaml" },
  { path: "docker-compose.yml" },
  { path: ".github/workflows" },
  { path: "debian/control", packaging: { format: "deb", tool: "dpkg-deb" } },
  { path: "PKGBUILD", packaging: { format: "pacman", tool: "makepkg" } },
  { path: "snapcraft.yaml", packaging: { format: "snap", tool: "snapcraft" } },
  { path: "snap/snapcraft.yaml", packaging: { format: "snap", tool: "snapcraft" } },
  { path: "AppImageBuilder.yml", packaging: { format: "AppImage", tool: "appimagetool" } },
  { path: ".appimage-builder.yml", packaging: { format: "AppImage", tool: "appimagetool" } },
];

/** The packaging tool a project marker needs, or null when it is not a packaging manifest. */
export function packagingToolFor(marker: string): string | null {
  const fixed = PROJECT_MARKERS.find((entry) => entry.path === marker)?.packaging?.tool;
  if (fixed) return fixed;
  if (marker.endsWith(".spec")) return "rpmbuild";
  if (marker === "flatpak" || /\.flatpak\.(json|ya?ml)$/.test(marker)) return "flatpak-builder";
  return null;
}

/** Manifests scanned for toolkit/framework dependencies, and the cap read from each. */
const MANIFESTS = [
  "Cargo.toml",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "CMakeLists.txt",
  "meson.build",
];
const MANIFEST_LIMIT = 8 * 1024;
const ENTRY_LIMIT = 200;
const SIGNAL_LIMIT = 40;

/**
 * Dependency names that name a toolkit or framework. Matched per manifest line; the first
 * match per (id, file) is kept with that line as evidence.
 */
const DEPENDENCY_SIGNALS: { id: string; pattern: RegExp }[] = [
  { id: "gtk4", pattern: /\bgtk4\b|\bgtk\+?-4|\bGTK4\b/ },
  { id: "libadwaita", pattern: /\blibadwaita\b|\badw(?:::| =|>=)/ },
  { id: "qt6", pattern: /\bQt6\b|\bqt6\b|\bPySide6\b|\bPyQt6\b/ },
  { id: "kirigami", pattern: /\bKirigami\b/i },
  { id: "slint", pattern: /\bslint\b/ },
  { id: "egui", pattern: /\begui\b/ },
  { id: "iced", pattern: /\biced\b/ },
  { id: "wxwidgets", pattern: /\bwxWidgets\b|\bwxPython\b|\bwx\b/ },
  { id: "fltk", pattern: /\bfltk\b/i },
  { id: "sdl3", pattern: /\bSDL3\b|\bsdl3\b/ },
  { id: "imgui", pattern: /\bimgui\b/i },
  { id: "ratatui", pattern: /\bratatui\b/ },
  { id: "cursive", pattern: /\bcursive\b/ },
  { id: "bubbletea", pattern: /bubbletea/ },
  { id: "textual", pattern: /\btextual\b/ },
  { id: "ink", pattern: /"ink"\s*:/ },
  { id: "opentui", pattern: /\bopentui\b/ },
  { id: "terminal-gui", pattern: /Terminal\.Gui/ },
  { id: "ncurses", pattern: /\bncurses\b|\bcurses\b/ },
  { id: "gettext", pattern: /\bgettext\b|\bmsgfmt\b/ },
  { id: "aya", pattern: /\baya\b/ },
  { id: "tokio-uring", pattern: /\btokio-uring\b/ },
  { id: "io-uring", pattern: /\bio-uring\b|\bliburing\b/ },
  { id: "pygobject", pattern: /\bPyGObject\b|\bpygobject\b/ },
];

/** Files that are themselves GUI/TUI/i18n artifacts, by extension. */
const ARTIFACT_SIGNALS: { suffix: string; id: string; evidence: string }[] = [
  { suffix: ".ui", id: "qt6", evidence: "Qt Designer .ui file" },
  { suffix: ".qml", id: "qt6", evidence: "QML file" },
  { suffix: ".blp", id: "gtk4", evidence: "GTK Blueprint file" },
  { suffix: ".po", id: "gettext", evidence: "gettext catalog" },
  { suffix: ".pot", id: "gettext", evidence: "gettext template" },
  { suffix: ".desktop.in", id: "intltool", evidence: "intltool-translated desktop entry" },
];

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function readCapped(file: string): string | null {
  try {
    return readFileSync(file, "utf8").slice(0, MANIFEST_LIMIT);
  } catch {
    return null;
  }
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir).slice(0, ENTRY_LIMIT);
  } catch {
    return [];
  }
}

/** The project's packaging/build/CI markers (fixed paths, `*.spec`, Flatpak manifests). */
export function scanMarkers(dir: string): string[] {
  if (!isDir(dir)) return [];
  const found: string[] = [];
  for (const marker of PROJECT_MARKERS) {
    if (existsSync(join(dir, marker.path))) found.push(marker.path);
  }
  for (const entry of entries(dir)) {
    if (entry.endsWith(".spec")) found.push(entry);
    if (/\.flatpak\.(json|ya?ml)$/.test(entry) || entry === "flatpak") found.push(entry);
  }
  return found;
}

/**
 * The GUI/TUI/i18n/io_uring/eBPF toolkits the project's own files name: dependency lines in
 * its manifests and GUI/translation artifacts at its root (or in `po/`). Reads only capped
 * text files; nothing is executed.
 */
export function scanSignals(dir: string): LinuxProjectSignal[] {
  if (!isDir(dir)) return [];
  const signals: LinuxProjectSignal[] = [];
  const seen = new Set<string>();
  const add = (signal: LinuxProjectSignal) => {
    const key = `${signal.id}:${signal.file}`;
    if (seen.has(key) || signals.length >= SIGNAL_LIMIT) return;
    seen.add(key);
    signals.push(signal);
  };
  for (const manifest of MANIFESTS) {
    const text = readCapped(join(dir, manifest));
    if (text === null) continue;
    for (const line of text.split(/\r?\n/)) {
      for (const dep of DEPENDENCY_SIGNALS) {
        if (dep.pattern.test(line)) {
          add({ id: dep.id, file: manifest, evidence: line.trim().slice(0, 200) });
        }
      }
    }
  }
  for (const entry of entries(dir)) {
    const artifact = ARTIFACT_SIGNALS.find((a) => entry.endsWith(a.suffix));
    if (artifact) add({ id: artifact.id, file: entry, evidence: artifact.evidence });
  }
  for (const entry of entries(join(dir, "po"))) {
    const artifact = ARTIFACT_SIGNALS.find((a) => entry.endsWith(a.suffix));
    if (artifact) add({ id: artifact.id, file: `po/${entry}`, evidence: artifact.evidence });
  }
  return signals;
}
