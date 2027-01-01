import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readTextFile, renameOver } from "./json-file-retry";

/** Read and parse a JSON file; `undefined` when missing or unparsable. Throws while locked. */
export function readJsonFile(file: string): unknown {
  const text = readTextFile(file);
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Write JSON atomically (temp file + rename) so readers never see a partial file. */
export function writeJsonFile(file: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, mode ? { mode } : undefined);
  renameOver(tmp, file);
}
