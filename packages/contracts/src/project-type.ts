import { z } from "zod";

/**
 * A project type detected from marker files in the project folder (§9 Project-type scaffolding,
 * #103): a Minecraft Paper plugin, a Minecraft mod, a desktop launcher (Electron/Tauri) or a web
 * app. Detection is a suggestion with the evidence named (the marker files found), never an
 * auto-applied change: a starter `.codeden/project.json` snippet is offered, the owner may edit
 * it, and nothing is written until they apply it. Projects with no markers never get a suggestion.
 *
 * Priority when several types match (multi-module ambiguity): `minecraft-mod` > `minecraft-paper`
 * > `launcher` > `web`. A plugin marker beats a bare `package.json`, and an Electron/Tauri config
 * beats the web scripts a launcher app also has.
 */
export const ProjectType = z.enum(["minecraft-paper", "minecraft-mod", "launcher", "web"]);
export type ProjectType = z.infer<typeof ProjectType>;

/** What detecting a project's type found: the type and the marker files that named it. */
export const ProjectTypeDetection = z.object({
  type: ProjectType,
  /** Human label, e.g. "Paper plugin". */
  label: z.string().min(1),
  /** Marker files found, relative to the project root, e.g. `paper-plugin.yml`. */
  evidence: z.array(z.string().min(1)).min(1),
});
export type ProjectTypeDetection = z.infer<typeof ProjectTypeDetection>;

/**
 * A detected type plus its starter `.codeden/project.json` snippet (JSON text, editable before it
 * is applied), and the date the per-type command shapes were surveyed: ecosystems move, so the
 * templates pin command shapes only and are kept tiny.
 */
export const ProjectTypeSuggestion = ProjectTypeDetection.extend({
  /** Starter `project.json` snippet as JSON text; lands verbatim (after owner edits) on apply. */
  snippet: z.string().min(1),
  /** Date (`YYYY-MM-DD`) the template's command shapes were last surveyed. */
  surveyDate: z.string().min(1),
});
export type ProjectTypeSuggestion = z.infer<typeof ProjectTypeSuggestion>;

/**
 * `POST /api/projects/:id/project-type/apply` request: the snippet as the owner edited it. Existing
 * checks are never overwritten unless `replaceChecks` is set — an explicit UI action, never the
 * default.
 */
export const ApplyProjectTypeRequest = z.object({
  snippet: z.string().trim().min(1).max(10_000),
  replaceChecks: z.boolean().default(false),
});
export type ApplyProjectTypeRequest = z.infer<typeof ApplyProjectTypeRequest>;
