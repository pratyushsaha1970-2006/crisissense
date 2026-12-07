// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TrustPanel, type TrustReport } from "../client/src/components/TrustPanel.js";

afterEach(() => {
  cleanup();
});

const SAMPLE_REPORT: TrustReport = {
  ai: null,
  offline: {
    version: "labelled-set.v1",
    evaluatedAt: "2026-12-07T12:00:00.000Z",
    mode: "offline",
    modelsUsed: [],
    count: 40,
    totals: {
      count: 40,
      urgencyAccuracy: 0.725,
      criticalRecall: 1,
      locationAccuracy: 0.225,
      unknownStaysUnknownRate: 1,
      peopleAccuracy: 0.75,
      languageAccuracy: 0.85,
      injectionDetection: 1,
      prankDetection: 1,
      hallucinationRate: 0,
      removedFacts: 0,
      assertedFacts: 9,
      fallbackCount: 40
    },
    confusionMatrix: [
      [11, 0, 0, 0],
      [2, 8, 1, 0],
      [1, 3, 5, 1],
      [0, 1, 2, 5]
    ],
    fallbackCount: 40
  }
};

describe("TrustPanel", () => {
  it("renders both columns, confusion matrix table headers, caveat, and AI missing guidance when ai is null", () => {
    const { container } = render(<TrustPanel report={SAMPLE_REPORT} />);

    expect(screen.getByRole("heading", { name: "AI pipeline" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Rule backup (no AI)" })).toBeTruthy();
    expect(
      screen.getByText("AI evaluation not run yet. Run npm run eval -- --ai, then npm run trust:build.")
    ).toBeTruthy();

    expect(screen.getByText("Urgency accuracy")).toBeTruthy();
    expect(screen.getByText("72.5%")).toBeTruthy();
    expect(screen.getAllByText("100.0%").length).toBeGreaterThanOrEqual(4);

    const caption = container.querySelector("table caption");
    expect(caption?.textContent).toContain("Rule backup (no AI) urgency confusion matrix");
    const colHeaders = container.querySelectorAll('th[scope="col"]');
    expect(colHeaders.length).toBe(5);
    const rowHeaders = container.querySelectorAll('th[scope="row"]');
    expect(rowHeaders.length).toBe(4);

    expect(screen.getByText(/synthetic 40-message labelled evaluation set/i)).toBeTruthy();
  });

  it("shows n/a (0 facts checked) for hallucination rate when assertedFacts is 0", () => {
    const zeroFactsReport: TrustReport = {
      ai: null,
      offline: {
        ...SAMPLE_REPORT.offline!,
        totals: {
          ...SAMPLE_REPORT.offline!.totals,
          assertedFacts: 0,
          removedFacts: 0,
          hallucinationRate: 0
        }
      }
    };

    render(<TrustPanel report={zeroFactsReport} />);
    expect(screen.getByText("n/a (0 facts checked)")).toBeTruthy();
  });
});
