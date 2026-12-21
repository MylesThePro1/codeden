import { describe, expect, it } from "vitest";
import {
  type WindowsSetupFacts,
  windowsSetupAdvice,
  windowsSetupFacts,
} from "../src/doctor-advice";

const facts = (over: Partial<WindowsSetupFacts> = {}): WindowsSetupFacts => ({
  platform: "win32",
  paths: [{ path: "C:\\Users\\me\\.codeden\\wt", filesystem: "NTFS" }],
  ...over,
});

describe("Windows setup advice", () => {
  it("suggests a Dev Drive for workspaces on NTFS, with the trade-off", () => {
    const text = windowsSetupAdvice(facts()).join("\n");
    expect(text).toContain("Dev Drive");
    expect(text).toContain("C:\\Users\\me\\.codeden\\wt is on NTFS");
    expect(text).toContain("Trade-off");
  });

  it("drops the Dev Drive suggestion when the volume is already ReFS", () => {
    const text = windowsSetupAdvice(
      facts({ paths: [{ path: "D:\\ws", filesystem: "ReFS" }] }),
    ).join("\n");
    expect(text).not.toContain("Dev Drive:");
    expect(text).toContain("Search indexing");
  });

  it("still suggests it when the filesystem can't be read", () => {
    const text = windowsSetupAdvice(facts({ paths: [{ path: "D:\\ws", filesystem: null }] })).join(
      "\n",
    );
    expect(text).toContain("couldn't read");
  });

  it("leaves out the indexing suggestion when the folders are known to be excluded", () => {
    const text = windowsSetupAdvice(facts({ searchExcluded: true })).join("\n");
    expect(text).not.toContain("Search indexing");
    expect(text).toContain("Dev Drive");
  });

  it("says nothing outside Windows", () => {
    expect(windowsSetupAdvice(facts({ platform: "linux" }))).toEqual([]);
    expect(windowsSetupAdvice(facts({ platform: "darwin" }))).toEqual([]);
  });
});

describe("gathering the Windows facts", () => {
  it("runs nothing off Windows", async () => {
    await expect(windowsSetupFacts(["C:\\ws"], { platform: "linux" })).resolves.toEqual({
      platform: "linux",
      paths: [],
    });
  });
});
