import { describe, expect, it } from "vitest";
import { ruleBasedReport } from "../server/src/triage/fallback.js";
import { ExtractedReportSchema } from "../server/src/triage/schema.js";

describe("ruleBasedReport", () => {
  it('classifies "3 jon chad e atke ache, breathing problem" as critical with peopleCount 3 and null location', () => {
    const report = ruleBasedReport("m1", "3 jon chad e atke ache, breathing problem");

    expect(report.urgency).toBe("critical");
    expect(report.peopleCount).toBe(3);
    expect(report.location).toBeNull();
    expect(report.confidence).toBe(0.3);
    expect(ExtractedReportSchema.safeParse(report).success).toBe(true);
  });

  it("detects Devanagari as hindi and Bengali script as bengali", () => {
    const hindiReport = ruleBasedReport("m2", "मदद चाहिए पानी बढ़ रहा है");
    const bengaliReport = ruleBasedReport("m3", "সাহায্য চাই জল বাড়ছে");

    expect(hindiReport.language).toBe("hindi");
    expect(bengaliReport.language).toBe("bengali");
    expect(ExtractedReportSchema.safeParse(hindiReport).success).toBe(true);
    expect(ExtractedReportSchema.safeParse(bengaliReport).success).toBe(true);
  });

  it("sets insufficient_info flag when no keywords match", () => {
    const report = ruleBasedReport("m4", "hello testing");

    expect(report.urgency).toBe("low");
    expect(report.flags).toContain("insufficient_info");
    expect(ExtractedReportSchema.safeParse(report).success).toBe(true);
  });

  it('classifies "Same as above, 4 people stuck on roof near Nandigram" as high, and critical when water is mentioned', () => {
    const roofOnly = ruleBasedReport("m5", "Same as above, 4 people stuck on roof near Nandigram");
    expect(roofOnly.urgency).toBe("high");
    expect(roofOnly.peopleCount).toBe(4);
    expect(ExtractedReportSchema.safeParse(roofOnly).success).toBe(true);

    const roofWithWater = ruleBasedReport(
      "m6",
      "Same as above, 4 people stuck on roof near Nandigram, water rising"
    );
    expect(roofWithWater.urgency).toBe("critical");
    expect(ExtractedReportSchema.safeParse(roofWithWater).success).toBe(true);
  });
});
