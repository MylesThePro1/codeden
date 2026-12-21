# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: m1.spec.ts >> M1 flow with the Fake provider
- Location: e2e\m1.spec.ts:46:1

# Error details

```
Error: expect(received).toEqual(expected) // deep equality

- Expected  -  1
+ Received  + 17

- Array []
+ Array [
+   Object {
+     "help": "Elements must meet minimum color contrast ratio thresholds",
+     "impact": "serious",
+     "nodes": Array [
+       Object {
+         "html": "<span class=\"hidden @[16rem]:inline\">3:50 PM </span>",
+         "target": ".\\@\\[16rem\\]\\:inline",
+       },
+       Object {
+         "html": "<span data-relative=\"true\">just now</span>",
+         "target": "span[data-relative=\"true\"]",
+       },
+     ],
+     "rule": "color-contrast",
+   },
+ ]
```

# Page snapshot

```yaml
- generic [ref=f1e2]:
  - generic [ref=f1e3]:
    - complementary [ref=f1e4]:
      - generic [ref=f1e5]:
        - generic [ref=f1e9]: CodeDen
        - button "Collapse sidebar" [ref=f1e10]
      - generic [ref=f1e11]:
        - button "New session" [ref=f1e12]
        - button "Search or run… Ctrl K" [ref=f1e17]:
          - generic [ref=f1e21]: Search or run…
          - generic [ref=f1e22]:
            - generic [ref=f1e23]: Ctrl
            - generic [ref=f1e24]: K
      - navigation [ref=f1e25]:
        - link "Orchestrator" [ref=f1e26] [cursor=pointer]:
          - /url: /
        - link "Control" [ref=f1e32] [cursor=pointer]:
          - /url: /control
        - link "Inbox 1" [ref=f1e37] [cursor=pointer]:
          - /url: /inbox
          - generic [ref=f1e41]: Inbox
          - generic [ref=f1e42]: "1"
        - link "Work queue" [ref=f1e43] [cursor=pointer]:
          - /url: /work-queue
        - link "Usage" [ref=f1e48] [cursor=pointer]:
          - /url: /reports
      - region "Projects" [ref=f1e58]:
        - generic [ref=f1e59]:
          - generic [ref=f1e60]: Projects
          - button "Add project" [ref=f1e61]
        - generic [ref=f1e63]:
          - button "Reorder demo-repo" [ref=f1e64]
          - button "demo-repo" [ref=f1e72]:
            - generic [aria-hidden] [ref=f1e75]: d
          - generic:
            - link "Project home" [ref=f1e79] [cursor=pointer]:
              - /url: /projects/27138e54-b804-4be0-8086-fc3915ec2cdd
            - link "New session" [ref=f1e83] [cursor=pointer]:
              - /url: /projects/27138e54-b804-4be0-8086-fc3915ec2cdd/new
            - button "demo-repo actions" [ref=f1e85]
        - status [ref=f1e90]
      - link "Providers 1/1 ready" [ref=f1e91] [cursor=pointer]:
        - /url: /settings/providers
        - text: Providers
        - generic [ref=f1e95]: 1/1 ready
      - generic [ref=f1e96]:
        - button "Keyboard shortcuts" [ref=f1e97]
        - button "Light theme" [ref=f1e98]
        - link "Agent configuration" [ref=f1e99] [cursor=pointer]:
          - /url: /agents
        - link "Settings" [ref=f1e100] [cursor=pointer]:
          - /url: /settings/general
    - separator "Resize sidebar" [ref=f1e101]
    - main [ref=f1e104]:
      - generic [ref=f1e107]:
        - generic [ref=f1e108]:
          - generic "Needs you" [ref=f1e109]
          - generic [ref=f1e112]:
            - heading "Say hello [approval]" [level=1] [ref=f1e113]
            - generic [ref=f1e114]: Needs you
          - link "local · On disk" [ref=f1e116] [cursor=pointer]:
            - /url: /settings/storage
          - generic [ref=f1e117]:
            - button "Jump to a prompt in this session" [ref=f1e118]
            - button "Stop turn" [ref=f1e119]
            - button "Toggle terminal" [ref=f1e120]
            - button "Toggle right panel" [ref=f1e121]
            - button "More" [ref=f1e122]
        - generic [ref=f1e126]:
          - generic [ref=f1e129]:
            - generic [ref=f1e130]: Say hello [approval]
            - time [ref=f1e133]:
              - generic [ref=f1e134]: 3:50 PM
              - text: (just now)
          - generic [ref=f1e137]:
            - paragraph [ref=f1e139]: "Echo: Say hello [approval]"
            - generic [ref=f1e140]:
              - button "Copy" [ref=f1e141]
              - button "Read aloud" [ref=f1e145]
          - generic [ref=f1e152]:
            - generic [ref=f1e153]:
              - generic [ref=f1e157]: Todos
              - generic [ref=f1e158]: 1/2 done
            - list [ref=f1e161]:
              - listitem [ref=f1e162]:
                - generic [ref=f1e166]: Read the request
              - listitem [ref=f1e167]:
                - generic [ref=f1e170]: Run the checks
          - generic [ref=f1e173]:
            - generic [ref=f1e174]:
              - generic [ref=f1e177]: Approval needed
              - generic [ref=f1e178]: Command
            - generic [ref=f1e179]:
              - paragraph [ref=f1e180]: "Run `echo hello` outside the sandbox"
              - generic [ref=f1e181]:
                - generic [ref=f1e182]:
                  - term [ref=f1e183]: "What happens:"
                  - definition [ref=f1e184]: The command runs with your permissions.
                - generic [ref=f1e185]:
                  - term [ref=f1e186]: "What could go wrong:"
                  - definition [ref=f1e187]: Scripted approval from the Fake provider
                - generic [ref=f1e188]:
                  - term [ref=f1e189]: "Can it be undone:"
                  - definition [ref=f1e190]: "Not always: whatever it deletes or overwrites is gone."
              - generic [ref=f1e191]: $ echo hello
              - generic [ref=f1e192]:
                - button "Approve once" [ref=f1e193]
                - button "Deny" [ref=f1e194]
                - button "Always allow this session" [ref=f1e195]
        - generic [ref=f1e197]:
          - status [ref=f1e198]
          - generic [ref=f1e199]:
            - combobox "Message" [active] [ref=f1e200]
            - generic [ref=f1e201]:
              - button "Attach files" [ref=f1e202]
              - 'button "Provider and model: Fake (scripted) Fake 1" [ref=f1e203]':
                - generic [aria-hidden] [ref=f1e205]: f
                - generic [ref=f1e206]: Fake 1
              - button "Permissions" [ref=f1e207]: Auto
              - button "Plan mode" [ref=f1e208]
              - button "Verified goal" [ref=f1e209]: Goal
              - generic [ref=f1e210]:
                - generic [ref=f1e211]:
                  - button "Queue" [pressed] [ref=f1e212]
                  - button "Steer" [ref=f1e214]
                - button "Dictate · Ctrl Shift M" [ref=f1e218]
                - button "Stop" [ref=f1e219]
    - separator "Resize panel" [ref=f1e220]
    - complementary [ref=f1e223]:
      - generic [ref=f1e224]:
        - tablist [ref=f1e225]:
          - tab "Diff" [selected] [ref=f1e226]
          - tab "Files" [ref=f1e229]
          - tab "Browser" [ref=f1e234]
          - tab "Terminal" [ref=f1e238]
          - tab "Issue / PR" [ref=f1e242]
          - tab "Details" [ref=f1e247]
        - button "Close panel" [ref=f1e250]
      - generic [ref=f1e252]:
        - generic [ref=f1e253]:
          - generic "codeden/say-hello-approval-1811" [ref=f1e258]
          - generic [ref=f1e259]: clean
          - generic [ref=f1e260]:
            - button "Commit" [disabled]
            - button "Push" [ref=f1e261]
        - generic [ref=f1e262]:
          - button "All changes" [ref=f1e263]
          - generic [ref=f1e265]:
            - button "Refresh diff" [ref=f1e266]
            - button "Toggle wrap" [ref=f1e267]
            - button "Toggle split view" [ref=f1e268]
        - generic [ref=f1e270]:
          - paragraph [ref=f1e274]: No changes yet
          - generic [ref=f1e275]: Diffs appear here from the session's turn checkpoints.
      - region "System usage" [ref=f1e276]:
        - 'button "CPU: CPU 100% of 12 cores" [ref=f1e277]':
          - generic [aria-hidden] [ref=f1e278]: CPU
          - generic [ref=f1e281]: 100%
        - 'button "Memory: Memory 24.2 GB of 31.8 GB in use" [ref=f1e282]':
          - generic [aria-hidden] [ref=f1e283]: RAM
          - generic [ref=f1e286]: 76%
        - 'button "GPU: NVIDIA GeForce RTX 3050 Ti Laptop GPU · 40% busy · 1.5 GB of 4.0 GB video memory" [ref=f1e287]':
          - generic [aria-hidden] [ref=f1e288]: GPU
          - generic [ref=f1e291]: 40%
        - button "Hide system usage" [ref=f1e292]
    - generic [ref=f1e296]:
      - heading "Command palette" [level=2] [ref=f1e297]
      - paragraph [ref=f1e298]: Search for a command to run...
  - region "Notifications alt+T":
    - list:
      - listitem [ref=f1e299]:
        - generic [ref=f1e303]:
          - generic [ref=f1e308]:
            - generic [ref=f1e309]: Approval needed
            - generic [ref=f1e310]: "Run `echo hello` outside the sandbox"
          - button "Open" [ref=f1e311]
          - button "Dismiss" [ref=f1e312]
```

# Test source

```ts
  1  | import AxeBuilder from "@axe-core/playwright";
  2  | import { expect, type Page } from "@playwright/test";
  3  | 
  4  | export interface A11yOptions {
  5  |   /** Scan only this selector's subtree (a dialog, a panel). */
  6  |   include?: string;
  7  |   /** Leave out regions that are known to be dynamic or third-party. */
  8  |   exclude?: string[];
  9  | }
  10 | 
  11 | /**
  12 |  * Fails on the serious and critical axe-core violations of the WCAG A/AA rules. Moderate
  13 |  * and minor findings are printed, not failed: this guards the key flows, not a perfect
  14 |  * score. A finding lists its rule and the first few elements, so a red run says what to fix.
  15 |  */
  16 | export async function expectAccessible(page: Page, options: A11yOptions = {}) {
  17 |   let scan = new AxeBuilder({ page })
  18 |     .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
  19 |     // Known debt, not a regression of a flow: the model picker, the permissions menu and
  20 |     // the CPU meter triggers name themselves without their visible text (WCAG 2.5.3).
  21 |     // Renaming them is a web UI change of its own; the other rules still guard the flows.
  22 |     .disableRules(["label-content-name-mismatch"]);
  23 |   if (options.include) scan = scan.include(options.include);
  24 |   for (const selector of options.exclude ?? []) scan = scan.exclude(selector);
  25 |   const results = (await scan.analyze()) as {
  26 |     violations: {
  27 |       id: string;
  28 |       impact?: string | null;
  29 |       help: string;
  30 |       nodes: { target: string[]; html: string }[];
  31 |     }[];
  32 |   };
  33 |   const blocking = results.violations.filter(
  34 |     (v) => v.impact === "serious" || v.impact === "critical",
  35 |   );
  36 |   const rest = results.violations.filter((v) => v.impact !== "serious" && v.impact !== "critical");
  37 |   if (rest.length > 0) {
  38 |     console.log(`axe: ${rest.length} non-blocking finding(s): ${rest.map((v) => v.id).join(", ")}`);
  39 |   }
  40 |   expect(
  41 |     blocking.map((v) => ({
  42 |       rule: v.id,
  43 |       impact: v.impact,
  44 |       help: v.help,
  45 |       nodes: v.nodes.slice(0, 3).map((n) => ({ target: n.target.join(" "), html: n.html })),
  46 |     })),
> 47 |   ).toEqual([]);
     |     ^ Error: expect(received).toEqual(expected) // deep equality
  48 | }
  49 | 
```