// What the docs guard knows was removed, and the mentions it lets stay.
//
// Add a REMOVED entry in the same pull request that removes a behaviour or a symbol the docs
// or comments describe: name what went and what replaced it, and write patterns from the
// wording that was actually removed (narrow, case-insensitive), not a broad word like "mode".
// A legitimate historical mention ("if it remembered the pixel mode of earlier versions") goes
// in ALLOWED with the file, a pattern for the line and a reason. An ALLOWED entry that matches
// nothing fails the guard, so remove it when the prose goes.

export const REMOVED = [
  {
    id: "pixel-mode",
    what: "Pixel mode in the Factory view",
    replacedBy: 'Floor (docs/software-factory.md, "Floor")',
    patterns: [/\bpixel mode\b/i],
  },
  {
    id: "gemini-provider-id",
    what: "The Gemini CLI provider id `gemini`",
    replacedBy: "the Antigravity CLI provider id `antigravity` (docs/getting-started.md)",
    patterns: [
      /provider\s+(?:id|ids?)\s*(?:is|=|:)?\s*`gemini`/i,
      /`gemini`\s+(?:is|as)\s+(?:the|a|your)\s+(?:provider|coding agent|agent)/i,
      /choose\s+`gemini`/i,
    ],
  },
];

export const ALLOWED = [
  {
    file: "docs/software-factory.md",
    entry: "pixel-mode",
    pattern: "remembered the pixel mode of earlier versions",
    reason: "History: tells a browser that remembered Pixel what it opens now.",
  },
  {
    file: "docs/DESIGN.md",
    entry: "pixel-mode",
    pattern: "replaced pixel mode, whose painter",
    reason: "History: says what Floor replaced.",
  },
  {
    file: "apps/web/src/components/factory-view/view-mode.ts",
    entry: "pixel-mode",
    pattern: "retired pixel mode",
    reason: "Code comment: a stored `pixel` value still opens Floor.",
  },
  {
    file: "docs/remote-runners.md",
    reference: "docs/self-hosting.md",
    reason:
      "A planned guide (the scope and acceptance criteria are the text around it), not written yet.",
  },
  {
    file: "apps/server/src/services/factory/test-files.ts",
    reference: "scripts/load_test.sh",
    reason: "An example name in a comment about what counts as a test file, not a repository file.",
  },
  {
    file: "changes/README.md",
    reference: "changes/73-changelog-fragments.md",
    reason: "The example fragment name in the format guide (`changes/<issue>-<slug>.md`).",
  },
  {
    file: "docs/remote-runners.md",
    reference: "scripts/prebuild.js",
    reason: "node-pty's own install script, quoted from its package, not ours.",
  },
  {
    file: "packages/providers/test/risk.test.ts",
    reference: "scripts/summarize.mjs",
    reason: "An example command line in a test, not a repository file.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/web-toolchain.md",
    reason: "A planned doc for Source E (web); its brief, session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/linux-toolchain.md",
    reason: "A planned doc for Source E (Linux); its brief, session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/android-toolchain.md",
    reason: "A planned doc for Source E (Android); its session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/xtool-toolchain.md",
    reason: "A planned doc for Source E (xtool); its session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/game-toolchain.md",
    reason: "A planned doc for Source G; its brief, session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/roblox-toolchain.md",
    reason: "A planned doc for Source G2; its brief, session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/embedded-niche-toolchain.md",
    reason: "A planned doc for Source H; its brief, session and scope are in this plan.",
  },
  {
    file: "docs/fork-master-plan.md",
    reference: "docs/minecraft-toolchain.md",
    reason: "A planned doc for Source I; its brief, session and scope are in this plan.",
  },
];
