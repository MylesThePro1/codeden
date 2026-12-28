import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandMark, ProviderMark } from "../src/components/common/bits";
import { providerLogo, providerMark } from "../src/components/common/provider-logos";

describe("provider logos", () => {
  it.each(["pi", "grok", "kiro", "capy", "freebuff"])(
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

  it.each(["freecode", "freepi", "deepai"])(
    "shows %s's own icon as provider and as service",
    (id) => {
      for (const mark of [
        <ProviderMark key="p" provider={id} />,
        <BrandMark key="b" brand={id} label={id} />,
      ]) {
        const { container } = render(mark);
        expect(container.querySelector(`img[data-provider-logo="${id}"]`)).not.toBeNull();
      }
    },
  );

  it.each(["reflection", "subquadratic", "particle"])("draws %s's own mark", (id) => {
    const { container } = render(<BrandMark brand={id} label={id} />);
    expect(container.querySelector(`svg[data-brand-logo="${id}"] path`)).not.toBeNull();
  });
});
