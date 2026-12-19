// Runs before the first paint (a plain script: the UI's CSP allows no inline ones). It applies
// the theme saved in this browser (`stores/theme.ts`, dark by default), so the loading screen
// and then the app open in it instead of flashing the other one. The app keeps the payload in
// `codeden.theme.boot` (see `lib/theme/resolve.ts`); only allowlisted variable names and plain
// string values are applied, never anything else from storage.
(() => {
  const root = document.documentElement;
  const read = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  };
  const saved = read("codeden.theme")?.state;
  const boot = read("codeden.theme.boot");
  const mode = boot?.mode ?? saved?.preference ?? "dark";
  const light = matchMedia("(prefers-color-scheme: light)").matches;
  const kind = mode === "system" ? (light ? "light" : "dark") : mode === "light" ? "light" : "dark";
  root.classList.toggle("dark", kind === "dark");
  const slot = boot?.[kind];
  if (!slot?.vars || typeof slot.vars !== "object") return;
  // A CSS colour only: the tokens are `#hex` or a functional colour, never a URL or arbitrary CSS.
  const color = /^(#[0-9a-f]{3,8}|(oklch|rgba?|hsla?)\([0-9a-z%.,\s/+-]*\))$/i;
  for (const [name, value] of Object.entries(slot.vars)) {
    if (/^[a-z0-9-]+$/.test(name) && typeof value === "string" && color.test(value)) {
      root.style.setProperty(`--${name}`, value);
    }
  }
  if (typeof slot.theme === "string") root.setAttribute("data-theme", slot.theme);
})();
