import { extract } from "./extractor.js";
import { ruleBasedReport } from "./fallback.js";
import { groundReport } from "./groundCheck.js";
import type { LlmClient } from "./llm.js";
import { maskPII } from "./pii.js";
import type { ExtractedReport, TriageResult } from "./schema.js";
import { decideVerification } from "./verification.js";

export async function triage(
  messages: readonly string[],
  llm: LlmClient | null
): Promise<TriageResult[]> {
  const items = messages.map((message, index) => ({
    id: `m${index + 1}`,
    text: maskPII(message)
  }));

  const extractedMap =
    llm !== null && items.length > 0
      ? await extract(items, llm)
      : new Map<string, ExtractedReport>();

  return items.map((item) => {
    const aiReport = extractedMap.get(item.id);

    if (aiReport !== undefined) {
      const grounded = groundReport(aiReport, item.text);
      const verification = decideVerification(grounded.report, "ai", grounded.reasons);
      return {
        id: item.id,
        originalText: item.text,
        report: grounded.report,
        source: "ai",
        needsVerification: verification.needsVerification,
        verificationReasons: verification.verificationReasons
      };
    }

    const fallbackReport = ruleBasedReport(item.id, item.text);
    const verification = decideVerification(fallbackReport, "fallback", []);
    return {
      id: item.id,
      originalText: item.text,
      report: fallbackReport,
      source: "fallback",
      needsVerification: verification.needsVerification,
      verificationReasons: verification.verificationReasons
    };
  });
}
