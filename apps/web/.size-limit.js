/**
 * Entry-chunk byte budget.
 *
 * `dist/assets/index-*.js` is the entry chunk of `vite build`: what the first
 * page load downloads before any page renders. `test/entry-chunk.test.ts`
 * guards the static import graph; this guards the bytes that graph produces.
 *
 * Baseline when the ratchet landed (2026-12-16): 339.1 kB raw / 105.3 kB gzip
 * (react-dom is ~60% of it). The limits sit just above the baseline and start
 * warn-only (see `scripts/size-ratchet.mjs`). Tighten a limit whenever the
 * entry shrinks; never raise one to make a build green.
 */
export default [
  { name: "entry chunk (raw)", path: "dist/assets/index-*.js", limit: "340 kB", brotli: false },
  { name: "entry chunk (gzip)", path: "dist/assets/index-*.js", limit: "104.5 kB", gzip: true },
];
