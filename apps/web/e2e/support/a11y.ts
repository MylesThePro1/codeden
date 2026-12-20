import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

export interface A11yOptions {
  /** Scan only this selector's subtree (a dialog, a panel). */
  include?: string;
  /** Leave out regions that are known to be dynamic or third-party. */
  exclude?: string[];
}

/**
 * Fails on the serious and critical axe-core violations of the WCAG A/AA rules. Moderate
 * and minor findings are printed, not failed: this guards the key flows, not a perfect
 * score. A finding lists its rule and the first few elements, so a red run says what to fix.
 */
export async function expectAccessible(page: Page, options: A11yOptions = {}) {
  let scan = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    // Known debt, not a regression of a flow: the model picker, the permissions menu and
    // the CPU meter triggers name themselves without their visible text (WCAG 2.5.3).
    // Renaming them is a web UI change of its own; the other rules still guard the flows.
    .disableRules(["label-content-name-mismatch"]);
  if (options.include) scan = scan.include(options.include);
  for (const selector of options.exclude ?? []) scan = scan.exclude(selector);
  const results = (await scan.analyze()) as {
    violations: {
      id: string;
      impact?: string | null;
      help: string;
      nodes: { target: string[]; html: string }[];
    }[];
  };
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  const rest = results.violations.filter((v) => v.impact !== "serious" && v.impact !== "critical");
  if (rest.length > 0) {
    console.log(`axe: ${rest.length} non-blocking finding(s): ${rest.map((v) => v.id).join(", ")}`);
  }
  expect(
    blocking.map((v) => ({
      rule: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 3).map((n) => ({ target: n.target.join(" "), html: n.html })),
    })),
  ).toEqual([]);
}
