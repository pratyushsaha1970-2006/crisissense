import { describe, expect, it } from "vitest";
import { ExtractedReportSchema } from "../server/src/triage/schema.js";

function makeValidReport() {
  return {
    id: "m1",
    language: "english" as const,
    location: "Haldia dock",
    peopleCount: 3,
    injuries: ["breathing problem"],
    resourcesNeeded: ["rescue_boat", "ambulance"] as const,
    urgency: "critical" as const,
    confidence: 0.9,
    reason: "Three people are trapped near Haldia dock with breathing difficulties.",
    evidence: ["Haldia dock", "3", "breathing problem"],
    flags: [] as const
  };
}

describe("ExtractedReportSchema", () => {
  it("accepts a valid report", () => {
    const result = ExtractedReportSchema.safeParse(makeValidReport());
    expect(result.success).toBe(true);
  });

  it("rejects extra fields", () => {
    const result = ExtractedReportSchema.safeParse({
      ...makeValidReport(),
      extraField: "not allowed"
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid urgency value "urgent"', () => {
    const result = ExtractedReportSchema.safeParse({
      ...makeValidReport(),
      urgency: "urgent"
    });
    expect(result.success).toBe(false);
  });

  it("rejects confidence > 1 (1.5)", () => {
    const result = ExtractedReportSchema.safeParse({
      ...makeValidReport(),
      confidence: 1.5
    });
    expect(result.success).toBe(false);
  });
});
