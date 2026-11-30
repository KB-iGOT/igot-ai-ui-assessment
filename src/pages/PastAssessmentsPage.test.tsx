import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PastAssessmentsPage from "./PastAssessmentsPage";

const history = [
  {
    job_id: "practice_aaaa1111_user",
    status: "COMPLETED",
    created_at: "2026-11-20T10:00:00",
    course_names: ["Course A"],
    config: { assessment_type: "practice", difficulty: "intermediate", language: "english", total_questions: 5 },
  },
  {
    job_id: "scenario_bbbb2222_user",
    status: "COMPLETED",
    created_at: "2026-11-21T10:00:00",
    course_names: [],
    metadata: {
      config: {
        assessment_type: "scenario",
        difficulty: "beginner",
        // As the generate request sends it.
        difficulty_levels: '["beginner","advanced"]',
        language: "english",
        total_questions: 6,
      },
    },
  },
];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => history }))
  );
});
afterEach(() => vi.unstubAllGlobals());

const renderPage = async () => {
  render(
    <MemoryRouter>
      <PastAssessmentsPage />
    </MemoryRouter>
  );
  await screen.findByText("Course A");
};

const filterBy = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: /All Levels/ }));
  fireEvent.click(screen.getByRole("button", { name: label }));
};

describe("PastAssessmentsPage — level column", () => {
  it("shows each level of a multi-level scenario, and the single level of other types", async () => {
    await renderPage();
    expect(screen.getByText("Intermediate")).toBeInTheDocument();
    expect(screen.getByText("beginner")).toBeInTheDocument();
    expect(screen.getByText("advanced")).toBeInTheDocument();
  });

  it("finds a scenario under any of its levels", async () => {
    await renderPage();
    filterBy("Advanced");
    expect(screen.getByText("advanced")).toBeInTheDocument();
    expect(screen.queryByText("Course A")).not.toBeInTheDocument();
  });

  it("still filters other types by their single level", async () => {
    await renderPage();
    filterBy("Intermediate");
    expect(screen.getByText("Course A")).toBeInTheDocument();
    expect(screen.queryByText("advanced")).not.toBeInTheDocument();
  });
});
