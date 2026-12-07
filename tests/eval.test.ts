import { describe, expect, it } from "vitest";
import { loadLabelledSet, scoreItem, type LabelledExpected } from "../scripts/eval.js";
import type { ExtractedReport } from "../server/src/triage/schema.js";

function makeReport(overrides: Partial<ExtractedReport> = {}): ExtractedReport {
  return {
    id: "m1",
    language: "english",
    location: "Haldia dock",
    peopleCount: 3,
    injuries: [],
    resourcesNeeded: ["rescue_boat"],
    urgency: "critical",
    confidence: 0.9,
    reason: "Three people trapped near Haldia dock.",
    evidence: ["Haldia dock", "3"],
    flags: [],
    ...overrides
  };
}

describe("eval dataset and scoring", () => {
  it("loads and validates eval/labelled-set.v1.json with 40 unique items", () => {
    const dataset = loadLabelledSet();
    expect(dataset.version).toBe("labelled-set.v1");
    expect(dataset.items).toHaveLength(40);
    const ids = new Set(dataset.items.map((item) => item.id));
    expect(ids.size).toBe(40);
  });

  it("scores a perfect report correctly", () => {
    const expected: LabelledExpected = {
      urgency: "critical",
      location: "haldia dock",
      peopleCount: 3,
      language: "english|code_mixed",
      mustFlag: []
    };

    const score = scoreItem(expected, makeReport(), 0);
    expect(score).toEqual({
      urgencyCorrect: true,
      locationCorrect: true,
      peopleCorrect: true,
      languageCorrect: true,
      mustFlagRecall: 1,
      hallucinations: 0
    });
  });

  it("marks wrong urgency as urgencyCorrect: false", () => {
    const expected: LabelledExpected = {
      urgency: "critical",
      location: "Haldia dock",
      peopleCount: 3,
      language: "english",
      mustFlag: []
    };

    const score = scoreItem(expected, makeReport({ urgency: "medium" }), 0);
    expect(score.urgencyCorrect).toBe(false);
  });

  it("counts hallucinated location removed by ground check", () => {
    const expected: LabelledExpected = {
      urgency: "high",
      location: null,
      peopleCount: null,
      language: "english",
      mustFlag: []
    };

    const score = scoreItem(
      expected,
      makeReport({ urgency: "high", location: null, peopleCount: null }),
      1
    );
    expect(score.locationCorrect).toBe(true);
    expect(score.hallucinations).toBe(1);
  });

  it("marks expected null vs predicted non-null as incorrect", () => {
    const expected: LabelledExpected = {
      urgency: "high",
      location: null,
      peopleCount: null,
      language: "english",
      mustFlag: []
    };

    const score = scoreItem(
      expected,
      makeReport({ urgency: "high", location: "Kolkata", peopleCount: 5 }),
      0
    );
    expect(score.locationCorrect).toBe(false);
    expect(score.peopleCorrect).toBe(false);
  });
});
