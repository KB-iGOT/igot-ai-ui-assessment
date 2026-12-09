import { describe, expect, it } from "vitest";
import { hasCourseSelection } from "./AssessmentTypeSelector";

describe("hasCourseSelection", () => {
  it.each(["practice", "final", "comprehensive"])("is true for %s", (type) => {
    expect(hasCourseSelection(type)).toBe(true);
  });

  it.each(["standalone", "Competency", "scenario"])("is false for %s", (type) => {
    expect(hasCourseSelection(type)).toBe(false);
  });

  it("matches the lowercased types a saved job stores", () => {
    expect(hasCourseSelection("competency")).toBe(false);
    expect(hasCourseSelection(" Scenario ")).toBe(false);
  });

  it("treats a missing type as course-based, as before", () => {
    expect(hasCourseSelection(undefined)).toBe(true);
    expect(hasCourseSelection("")).toBe(true);
  });
});
