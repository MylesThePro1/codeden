import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DARK_THEME_PRESETS, LIGHT_THEME_PRESETS } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { cssToSrgb, type Rgb } from "@/lib/oklch";
import { CODEDEN_DARK, CODEDEN_LIGHT } from "@/lib/theme/codeden-tokens";
import { composite, contrast, formatOklch, toOklch } from "@/lib/theme/color";
import { auditContrast, TEXT_MIN } from "@/lib/theme/contrast";
import { presetsOf, THEME_PRESETS } from "@/lib/theme/presets";
import { applyResolvedTheme, bootOf, slotTheme, themeFor } from "@/lib/theme/resolve";
import { THEME_VARIABLES } from "@/lib/theme/tokens";

const css = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8");

/** The colour variables a top-level rule in `index.css` declares. */
function declared(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const vars = Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]),
  );
  delete vars.radius;
  return vars;
}

const defaults = {
  theme: "dark",
  darkTheme: "midnight",
  lightTheme: "codeden-light",
  custom: {
    dark: { base: "midnight", tokens: {} },
    light: { base: "codeden-light", tokens: {} },
  },
} as const;

describe("theme presets", () => {
  it("mirror CodeDen's own light and dark themes exactly as index.css declares them", () => {
    // CodeDen Light and Dark are the stylesheet's; the copies here only feed the swatches, the
    // editor and the contrast report, so they must never drift.
    expect(CODEDEN_LIGHT).toEqual(declared(":root"));
    expect(CODEDEN_DARK).toEqual(declared(".dark"));
  });

  it("set every colour variable the stylesheet declares, each one readable", () => {
    expect([...THEME_VARIABLES].sort()).toEqual(Object.keys(declared(".dark")).sort());
    for (const preset of Object.values(THEME_PRESETS)) {
      expect(Object.keys(preset.tokens).sort(), preset.id).toEqual([...THEME_VARIABLES].sort());
      for (const v of THEME_VARIABLES)
        expect(cssToSrgb(preset.tokens[v]), `${preset.id} ${v}`).not.toBeNull();
    }
  });

  it("match the contracts' preset ids and kinds", () => {
    expect(presetsOf("dark").map((p) => p.id)).toEqual([...DARK_THEME_PRESETS]);
    expect(presetsOf("light").map((p) => p.id)).toEqual([...LIGHT_THEME_PRESETS]);
  });

  it("meet WCAG 2.2 AA, and the high contrast ones keep text well above it", () => {
    for (const preset of Object.values(THEME_PRESETS).filter((p) => !p.builtIn)) {
      const failed = auditContrast(preset.tokens).filter((r) => !r.pass);
      expect(
        failed.map((r) => `${r.label}: ${r.ratio}`),
        preset.id,
      ).toEqual([]);
    }
    for (const id of ["contrast-dark", "contrast-light"] as const) {
      const results = auditContrast(THEME_PRESETS[id].tokens);
      const ratio = (label: string) => results.find((r) => r.label === label)?.ratio ?? 0;
      expect(ratio("Text on background"), id).toBeGreaterThanOrEqual(7);
      expect(ratio("Muted text on background"), id).toBeGreaterThanOrEqual(7);
    }
  });
});

describe("applying a theme", () => {
  it("sets every variable inline plus data-theme for a theme that isn't CodeDen's own", () => {
    const root = document.createElement("div");
    applyResolvedTheme(themeFor("dark", "hearth", { base: "codeden-dark", tokens: {} }), root);
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.getAttribute("data-theme")).toBe("hearth");
    for (const v of THEME_VARIABLES)
      expect(root.style.getPropertyValue(`--${v}`)).toBe(THEME_PRESETS.hearth.tokens[v]);
  });

  it("sets nothing but the mode for CodeDen's own themes, and clears an earlier theme", () => {
    const root = document.createElement("div");
    applyResolvedTheme(themeFor("dark", "dusk", { base: "codeden-dark", tokens: {} }), root);
    applyResolvedTheme(slotTheme(defaults, "light"), root);
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.hasAttribute("data-theme")).toBe(false);
    for (const v of THEME_VARIABLES) expect(root.style.getPropertyValue(`--${v}`)).toBe("");
  });

  it("gives the boot script nothing to apply for CodeDen's own themes, and the tokens for others", () => {
    const own = {
      ...defaults,
      darkTheme: "codeden-dark",
      lightTheme: "codeden-light",
      custom: {
        dark: { base: "codeden-dark", tokens: {} },
        light: { base: "codeden-light", tokens: {} },
      },
    } as const;
    expect(bootOf(own)).toEqual({
      mode: "dark",
      dark: { theme: null, vars: null },
      light: { theme: null, vars: null },
    });
    // A custom theme with nothing changed is still CodeDen's own.
    expect(slotTheme({ ...own, darkTheme: "custom" }, "dark").builtIn).toBe(true);
    const hearth = bootOf({ ...defaults, darkTheme: "hearth" });
    expect(hearth.dark).toEqual({ theme: "hearth", vars: THEME_PRESETS.hearth.tokens });
    // Midnight is the default, so a first paint has its colours to apply.
    expect(bootOf(defaults).dark).toEqual({
      theme: "midnight",
      vars: THEME_PRESETS.midnight.tokens,
    });
  });

  it("keeps Midnight readable where the UI fades disabled controls to 50% opacity", () => {
    // Disabled controls are exempt from AA (WCAG 1.4.3), but the restored near-black
    // palette must not make their text disappear: body text stays AA on every surface.
    const tokens = THEME_PRESETS.midnight.tokens;
    const page: Rgb = composite(tokens.background, [0, 0, 0]) ?? [0, 0, 0];
    const text = toOklch(tokens.foreground);
    if (!text) throw new Error("Midnight's foreground is not a readable colour");
    for (const bg of ["background", "card", "muted", "sidebar"] as const) {
      const surface: Rgb = composite(tokens[bg], page) ?? page;
      const faded = formatOklch(text.l, text.c, text.h, 0.5);
      const shown: Rgb = composite(faded, surface) ?? surface;
      expect(contrast(shown, surface), bg).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });
});
