import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { providerLogo, providerMark } from "../src/components/common/provider-logos";

describe("provider logos", () => {
  it.each(["pi", "grok", "kiro"])(
    "draws the real %s mark, in the app and on the factory floor",
    (id) => {
      const Logo = providerLogo(id);
      expect(Logo).toBeDefined();
      if (!Logo) return;
      const { container } = render(<Logo className="h-4" />);
      const svg = container.querySelector(`svg[data-provider-logo="${id}"]`);
      expect(svg?.querySelector("path")?.getAttribute("d")).toBe(providerMark(id)?.[0]?.d);
      expect(svg?.querySelector("path")?.getAttribute("fill-rule")).toBe("evenodd");
    },
  );
});
