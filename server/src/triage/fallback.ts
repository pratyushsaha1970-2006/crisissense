import type { ExtractedReport } from "./schema.js";

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;
const BENGALI_REGEX = /[\u0980-\u09FF]/;
const PEOPLE_COUNT_REGEX = /(\d+)\s*(?:people|persons|jon|jan|log|members)\b/i;

const CRITICAL_KEYWORDS = [
  "trapped",
  "atke",
  "drowning",
  "dub",
  "breathing",
  "saans",
  "unconscious",
  "behosh",
  "bleeding",
  "khoon",
  "fire",
  "aag",
  "baby",
  "pregnant",
  "missing",
  "washed away",
  "capsized",
  "ulte geche",
  "nikhonj"
] as const;

const HIGH_KEYWORDS = [
  "injured",
  "chot",
  "elderly",
  "buro",
  "sick",
  "water rising",
  "jal dhuke"
] as const;

const MEDIUM_KEYWORDS = [
  "food",
  "khana",
  "khabar",
  "water",
  "pani",
  "jol",
  "shelter"
] as const;

const STUCK_OR_STRANDED_RE = /\b(?:stuck|stranded)\b/i;
const ROOF_SURFACE_RE = /\b(?:roof|chad|chhat|terrace)\b/i;
const WATER_PRESENT_RE = /\b(?:water|flood|jol|jal|pani|dube)\b|জল|पानी/iu;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function detectLanguage(text: string): ExtractedReport["language"] {
  const hasDevanagari = DEVANAGARI_REGEX.test(text);
  const hasBengali = BENGALI_REGEX.test(text);
  if (hasDevanagari && !hasBengali) {
    return "hindi";
  }
  if (hasBengali && !hasDevanagari) {
    return "bengali";
  }
  return "other";
}

function extractPeopleCount(text: string): number | null {
  const match = PEOPLE_COUNT_REGEX.exec(text);
  if (!match) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100000) {
    return null;
  }
  return parsed;
}

function findMatches(normalizedText: string, keywords: readonly string[]): string[] {
  return keywords.filter((keyword) => {
    const pattern = new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "i");
    return pattern.test(normalizedText);
  });
}

export function ruleBasedReport(id: string, text: string): ExtractedReport {
  const normalizedText = text.trim().replace(/\s+/g, " ").toLowerCase();

  const criticalMatches = findMatches(normalizedText, CRITICAL_KEYWORDS);
  const highMatches = findMatches(normalizedText, HIGH_KEYWORDS);
  const mediumMatches = findMatches(normalizedText, MEDIUM_KEYWORDS);

  const stuckOnRoof =
    STUCK_OR_STRANDED_RE.test(normalizedText) && ROOF_SURFACE_RE.test(normalizedText);
  if (stuckOnRoof) {
    if (WATER_PRESENT_RE.test(normalizedText)) {
      criticalMatches.push("stuck on roof + water");
    } else {
      highMatches.push("stuck on roof");
    }
  }

  let urgency: ExtractedReport["urgency"] = "low";
  if (criticalMatches.length > 0) {
    urgency = "critical";
  } else if (highMatches.length > 0) {
    urgency = "high";
  } else if (mediumMatches.length > 0) {
    urgency = "medium";
  }

  const allMatches = [...criticalMatches, ...highMatches, ...mediumMatches];
  const matchedSummary = allMatches.length > 0 ? allMatches.join(", ") : "none";
  const reason = `AI unavailable, rule-based estimate: matched ${matchedSummary}`.slice(0, 240);

  return {
    id,
    language: detectLanguage(text),
    location: null,
    peopleCount: extractPeopleCount(text),
    injuries: [],
    resourcesNeeded: [],
    urgency,
    confidence: 0.3,
    reason,
    evidence: [],
    flags: allMatches.length === 0 ? ["insufficient_info"] : []
  };
}
