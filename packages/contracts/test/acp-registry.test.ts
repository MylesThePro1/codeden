import { describe, expect, it } from "vitest";
import { AcpRegistryResponse } from "../src";

describe("AcpRegistryResponse", () => {
  it("round-trips normalized registry entries", () => {
    const value = {
      agents: [
        {
          id: "auggie",
          name: "Auggie CLI",
          version: "1.3.1",
          description: "An agent",
          license: "proprietary",
          command: "npx",
          args: ["-y", "@augmentcode/auggie@1.3.1", "--acp"],
          distribution: "npx" as const,
        },
      ],
    };
    const parsed = AcpRegistryResponse.parse(value);
    expect(AcpRegistryResponse.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});
