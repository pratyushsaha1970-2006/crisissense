import { describe, expect, it } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import { ExtractedReportSchema } from "../server/src/triage/schema.js";
import { triage, TriageCache } from "../server/src/triage/triageService.js";

describe("offline fallback invariants on labelled-set.v1.json", () => {
  it("satisfies schema, null location, needsVerification=true, and PII masking for every labelled item", async () => {
    const dataset = loadLabelledSet();
    const output = await triage(
      dataset.items.map((item) => item.text),
      null,
      { cache: new TriageCache() }
    );

    expect(output.results).toHaveLength(dataset.items.length);

    for (const result of output.results) {
      expect(ExtractedReportSchema.safeParse(result.report).success, result.id).toBe(true);
      expect(result.report.location, result.id).toBeNull();
      expect(result.needsVerification, result.id).toBe(true);
      expect(result.originalText, result.id).not.toMatch(/\d{10}/);
      expect(result.originalText, result.id).not.toMatch(
        /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/
      );
    }
  });
});
