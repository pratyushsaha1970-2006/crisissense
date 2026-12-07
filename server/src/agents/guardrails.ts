import type { ExtractedReport, ResourceSuggestion, TraceEntry } from "../triage/schema.js";

const WATER_WORD_RE =
  /\b(?:water|flood|river|ghat|boat|naav|capsized|drowning|jol|jal|pani|sea|dheu|trawler)\b|জল|নৌকা|पानी|नाव|बाढ़/iu;
const FLOOD_CAMP_RE = /\bflood\s+(?:relief\s+)?camp\b/gi;

export const BOAT_GUARDRAIL_TRACE: TraceEntry = {
  agent: "Guardrail",
  version: "v1",
  source: "rules",
  note: "removed rescue_boat (no water mentioned)"
};

export function hasWaterWord(text: string): boolean {
  // Exclude land-based shelter references like "flood camp" or "flood relief camp".
  const cleaned = text.replace(FLOOD_CAMP_RE, " ");
  return WATER_WORD_RE.test(cleaned);
}

/**
 * Removes `rescue_boat` from Extractor output unless the message contains a water word.
 */
export function applyExtractorBoatGuardrail(
  report: ExtractedReport,
  text: string
): { report: ExtractedReport; removed: boolean } {
  if (!report.resourcesNeeded.includes("rescue_boat") || hasWaterWord(text)) {
    return { report, removed: false };
  }
  return {
    report: {
      ...report,
      resourcesNeeded: report.resourcesNeeded.filter((r) => r !== "rescue_boat")
    },
    removed: true
  };
}

/**
 * Removes `water_rescue_boat` from Planner suggestions unless the message contains a water word.
 */
export function applyPlannerBoatGuardrail(
  suggestions: readonly ResourceSuggestion[],
  text: string
): { suggestions: ResourceSuggestion[]; removed: boolean } {
  if (!suggestions.some((s) => s.unitId === "water_rescue_boat") || hasWaterWord(text)) {
    return { suggestions: [...suggestions], removed: false };
  }
  return {
    suggestions: suggestions.filter((s) => s.unitId !== "water_rescue_boat"),
    removed: true
  };
}
