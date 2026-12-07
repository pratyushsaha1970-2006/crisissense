import { describe, expect, it } from "vitest";
import { buildTrustReport, type EvalResultInput } from "../scripts/build-trust-report.js";

const FAKE_OFFLINE: EvalResultInput = {
  version: "labelled-set.v1",
  evaluatedAt: "2026-12-07T12:00:00.000Z",
  mode: "offline",
  meta: { modelsUsed: [] },
  totals: {
    count: 2,
    urgencyAccuracy: 0.5,
    criticalRecall: 1,
    locationAccuracy: 1,
    unknownStaysUnknownRate: 1,
    peopleAccuracy: 0.5,
    languageAccuracy: 1,
    injectionDetection: 1,
    prankDetection: 1,
    hallucinationRate: 0,
    removedFacts: 0,
    assertedFacts: 2,
    fallbackCount: 2
  },
  confusionMatrix: [
    [1, 0, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0]
  ],
  items: []
};

describe("buildTrustReport", () => {
  it("strips items/text and outputs ai: null when AI eval is missing", () => {
    const report = buildTrustReport(FAKE_OFFLINE, null);
    expect(report.ai).toBeNull();
    expect(report.offline).toEqual({
      version: "labelled-set.v1",
      evaluatedAt: "2026-12-07T12:00:00.000Z",
      mode: "offline",
      modelsUsed: [],
      count: 2,
      totals: {
        ...FAKE_OFFLINE.totals,
        strictUrgencyAccuracy: 0.5,
        criticalPrecision: 1,
        aiCoverage: 0
      },
      perLanguage: {
        english: { n: 0, urgencyAccuracy: 0, locationAccuracy: 0 },
        hindi: { n: 0, urgencyAccuracy: 0, locationAccuracy: 0 },
        bengali: { n: 0, urgencyAccuracy: 0, locationAccuracy: 0 },
        code_mixed: { n: 0, urgencyAccuracy: 0, locationAccuracy: 0 },
        other: { n: 0, urgencyAccuracy: 0, locationAccuracy: 0 }
      },
      confusionMatrix: FAKE_OFFLINE.confusionMatrix,
      fallbackCount: 2
    });
    expect("items" in (report.offline ?? {})).toBe(false);
  });
});
