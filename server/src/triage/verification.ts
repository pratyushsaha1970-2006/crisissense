import type { ExtractedReport } from "./schema.js";

export interface VerificationDecision {
  needsVerification: boolean;
  verificationReasons: string[];
}

export function decideVerification(
  report: ExtractedReport,
  source: "ai" | "fallback",
  groundReasons: readonly string[]
): VerificationDecision {
  const reasons: string[] = [];

  if (source === "fallback") {
    reasons.push("Rule-based fallback used");
  }

  if (report.confidence < 0.6) {
    reasons.push(`Low confidence (${report.confidence.toFixed(2)})`);
  }

  if (report.flags.length > 0) {
    reasons.push(`Flagged: ${report.flags.join(", ")}`);
  }

  for (const groundReason of groundReasons) {
    if (!reasons.includes(groundReason)) {
      reasons.push(groundReason);
    }
  }

  if ((report.urgency === "critical" || report.urgency === "high") && report.location === null) {
    reasons.push(`${report.urgency} urgency without a verified location`);
  }

  return {
    needsVerification: reasons.length > 0,
    verificationReasons: reasons
  };
}
