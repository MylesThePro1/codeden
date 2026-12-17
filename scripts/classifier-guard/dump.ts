// Classifies the verdict table with one classifier and prints the verdicts as JSON.
// `run.mjs` runs it twice, once for the base copy and once for the head source, so the two
// classifiers never share a process or their modules.
//
//   CLASSIFIER_SRC=<folder holding policy/risk.ts> pnpm exec tsx scripts/classifier-guard/dump.ts

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CASES, CONTEXTS } from "./corpus";

interface Verdict {
  risky?: boolean;
  action?: string;
  codeden?: true;
  always?: true;
  fullAllows?: true;
  reason?: string;
}

interface Classifier {
  classifyCommand: (input: string, ctx: unknown) => Verdict;
  classifyRead: (input: string, ctx: unknown) => Verdict;
  classifyWrite: (input: string, ctx: unknown) => Verdict;
  classifyGlob: (input: string, base: string | undefined, ctx: unknown) => Verdict;
  classifyFetch: (input: string, ctx: unknown) => Verdict;
}

const source = process.env.CLASSIFIER_SRC;
if (!source) throw new Error("CLASSIFIER_SRC is not set");

const classifier = (await import(pathToFileURL(join(source, "policy/risk.ts")).href)) as Classifier;

const rows = CASES.map((one) => {
  const ctx = CONTEXTS[one.context];
  try {
    let risk: Verdict;
    switch (one.kind) {
      case "command":
        risk = classifier.classifyCommand(one.input, ctx);
        break;
      case "read":
        risk = classifier.classifyRead(one.input, ctx);
        break;
      case "write":
        risk = classifier.classifyWrite(one.input, ctx);
        break;
      case "glob":
        risk = classifier.classifyGlob(one.input, one.base, ctx);
        break;
      case "fetch":
        risk = classifier.classifyFetch(one.input, ctx);
        break;
    }
    return { id: one.id, input: one.input, risk };
  } catch (error) {
    return {
      id: one.id,
      input: one.input,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

process.stdout.write(JSON.stringify(rows));
