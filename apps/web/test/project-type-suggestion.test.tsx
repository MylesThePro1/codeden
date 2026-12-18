import type { ProjectTypeSuggestion } from "@codeden/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectTypeSuggestionCard } from "@/components/composer/project-type-suggestion";
import type { CodeDenClient } from "@/lib/api/client";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const SUGGESTION: ProjectTypeSuggestion = {
  type: "web",
  label: "Web app",
  evidence: ["package.json"],
  snippet: '{\n  "checks": ["pnpm test"]\n}\n',
  surveyDate: "2026-12-16",
};

beforeEach(() => {
  localStorage.clear();
});

describe("the project-type suggestion card (#103)", () => {
  it("shows the evidence and applies the edited snippet without replacing checks", async () => {
    const apply = vi.fn<CodeDenClient["applyProjectTypeSnippet"]>(async () => ({
      checks: [],
      problems: [],
      suggestion: null,
    }));
    const client = { ...createMockClient(), applyProjectTypeSnippet: apply };
    renderWithClient(<ProjectTypeSuggestionCard projectId="p1" suggestion={SUGGESTION} />, client);

    expect(screen.getByTestId("project-type-suggestion").textContent).toContain(
      "Web app (package.json)",
    );
    const editor = screen.getByRole("textbox", {
      name: "Starter .codeden/project.json checks",
    }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '{\n  "checks": ["pnpm lint"]\n}\n' } });
    fireEvent.click(screen.getByRole("button", { name: "Apply starter checks" }));

    await waitFor(() =>
      expect(apply).toHaveBeenCalledWith("p1", '{\n  "checks": ["pnpm lint"]\n}\n', false),
    );
  });

  it("remembers a dismissal per project", () => {
    const { unmount } = renderWithClient(
      <ProjectTypeSuggestionCard projectId="p1" suggestion={SUGGESTION} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("project-type-suggestion")).toBeNull();
    unmount();

    renderWithClient(<ProjectTypeSuggestionCard projectId="p1" suggestion={SUGGESTION} />);
    expect(screen.queryByTestId("project-type-suggestion")).toBeNull();

    // Another project is not affected.
    renderWithClient(<ProjectTypeSuggestionCard projectId="p2" suggestion={SUGGESTION} />);
    expect(screen.getByTestId("project-type-suggestion")).toBeTruthy();
  });
});
