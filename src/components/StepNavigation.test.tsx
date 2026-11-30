import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import StepNavigation from "./StepNavigation";

/** On Configure after viewing a generated assessment: Results has been seen, but not marked completed. */
const renderOnConfigure = (extra: { topics?: string[]; courseIds?: string[]; canProceed?: boolean } = {}) => {
  const onStepChange = vi.fn();
  render(
    <StepNavigation
      currentStep="configuration"
      completedSteps={["content", "configuration"]}
      onStepChange={onStepChange}
      topics={extra.topics ?? []}
      courseIds={extra.courseIds ?? []}
      canProceed={extra.canProceed}
    />
  );
  return onStepChange;
};

const results = () => screen.getByRole("button", { name: /Results/ });

describe("StepNavigation — returning to Results", () => {
  it("still needs topics and a course when no override is given", () => {
    renderOnConfigure();
    expect(results()).toBeDisabled();
  });

  it("allows it with topics and a course, as before", () => {
    const onStepChange = renderOnConfigure({ topics: ["t"], courseIds: ["c"] });
    fireEvent.click(results());
    expect(onStepChange).toHaveBeenCalledWith("results");
  });

  it("allows it for a scenario whose own inputs are filled, with no topics or course", () => {
    const onStepChange = renderOnConfigure({ canProceed: true });
    expect(results()).toBeEnabled();
    fireEvent.click(results());
    expect(onStepChange).toHaveBeenCalledWith("results");
  });

  it("keeps it disabled for a scenario whose inputs are not filled", () => {
    renderOnConfigure({ canProceed: false, topics: ["t"], courseIds: ["c"] });
    expect(results()).toBeDisabled();
  });
});
