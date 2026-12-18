import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { detectLanguage, I18nProvider, useI18n } from "@/lib/i18n";

function Harness() {
  const { language, setLanguage, t } = useI18n();
  return (
    <div>
      <span data-testid="language">{language}</span>
      <span data-testid="translated">{t("nav.orchestrator")}</span>
      <span data-testid="fallback">{t("settings.about.mock")}</span>
      <span data-testid="interpolated">{t("inbox.waiting", { count: 3 })}</span>
      <button type="button" onClick={() => setLanguage("pt-BR")}>
        switch
      </button>
    </div>
  );
}

describe("detectLanguage", () => {
  it("picks the first supported browser language, any pt-* as pt-BR", () => {
    expect(detectLanguage(["pt-BR"])).toBe("pt-BR");
    expect(detectLanguage(["pt-PT"])).toBe("pt-BR");
    expect(detectLanguage(["en-US", "pt-BR"])).toBe("en");
    expect(detectLanguage(["fr-FR", "pt-BR"])).toBe("pt-BR");
    expect(detectLanguage(["fr-FR"])).toBe("en");
    expect(detectLanguage([])).toBe("en");
  });
});

describe("I18nProvider", () => {
  it("starts in English and re-renders in pt-BR once its pack loads", async () => {
    render(
      <I18nProvider language="en">
        <Harness />
      </I18nProvider>,
    );
    expect(screen.getByTestId("translated").textContent).toBe("Orchestrator");
    fireEvent.click(screen.getByRole("button", { name: "switch" }));
    await waitFor(() => expect(screen.getByTestId("translated").textContent).toBe("Orquestrador"));
    expect(screen.getByTestId("language").textContent).toBe("pt-BR");
    expect(document.documentElement.lang).toBe("pt-BR");
    expect(screen.getByTestId("interpolated").textContent).toBe("3 aguardando você");
  });

  it("falls back to English for a key pt-BR doesn't translate yet", async () => {
    render(
      <I18nProvider language="pt-BR">
        <Harness />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("translated").textContent).toBe("Orquestrador"));
    expect(screen.getByTestId("fallback").textContent).toBe(
      "Running against the built-in mock server.",
    );
  });
});
