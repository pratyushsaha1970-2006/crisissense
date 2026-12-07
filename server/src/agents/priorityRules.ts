import type {
  ExtractedReport,
  ResponseTarget,
  VulnerableGroup
} from "../triage/schema.js";

export const PRIORITY_RULES_VERSION = "rules.v1";

type UrgencyLevel = ExtractedReport["urgency"];

const SCORE_BANDS: Readonly<Record<UrgencyLevel, { min: number; max: number; base: number }>> = {
  critical: { min: 80, max: 100, base: 82 },
  high: { min: 60, max: 79, base: 62 },
  medium: { min: 30, max: 59, base: 35 },
  low: { min: 0, max: 29, base: 10 }
};

const RESPONSE_TARGETS: Readonly<Record<UrgencyLevel, ResponseTarget>> = {
  critical: "15 min",
  high: "1 hour",
  medium: "4 hours",
  low: "12 hours"
};

export interface LifeThreatMatch {
  matched: boolean;
  label: string | null;
}

const TRAPPED_RE = /\b(?:trapped|atke|stuck|stranded)\b|আটকে|आठके/iu;
const ROOF_SURFACE_RE = /\b(?:roof|chad|chhat|terrace)\b/i;
const WATER_ANY_RE =
  /(?:water|flood|jol|jal|pani|জল|जल|पानी)/iu;
const WATER_RISING_RE =
  /(?:water\s+rising|rising\s+water|jol\s+barche|jal\s+barche|jal\s+dhuke|jol\s+bhorti|pani\s+(?:bohot\s+)?badh|জল\s*বাড়ছে|जल\s*बढ़)/iu;
const FIRE_RE = /\b(?:fire|aag)\b|আগুন|आग/iu;
const PEOPLE_PRESENT_RE =
  /\b(?:people|persons|workers|worker|family|person|someone|jon|jan|log|members|inside|trapped|atke|manush)\b|জন|लोग/iu;
const COLLAPSE_RE = /\b(?:collapse|collapsed|buried|gir\s+gaya)\b|ভেঙে|गिर\s*गया/iu;

const UNCONDITIONAL_LIFE_THREATS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "trapped", pattern: /\btrapped\b/i },
  { label: "drowning / swept", pattern: /\b(?:drowning|dube|beh\s+gaya|swept|washed\s+away)\b|ডুবে|डूब/iu },
  { label: "capsized", pattern: /\b(?:capsized|ulte\s+geche)\b/i },
  { label: "unconscious", pattern: /\b(?:unconscious|behosh)\b|অজ্ঞান|बेहोश/iu },
  {
    label: "breathing emergency",
    pattern: /\b(?:not\s+breathing|breathing\s+problem|saans)\b|শ্বাস|सांस/iu
  },
  {
    label: "heavy bleeding",
    pattern: /\b(?:heavy\s+bleeding|bleeding|khoon)\b|রক্ত|खून/iu
  },
  { label: "snake bite", pattern: /\b(?:snake\s*bite|saap)\b|সাপ|सांप/iu },
  { label: "labour pain", pattern: /\blabou?r\s+pain\b|প্রসব/iu },
  { label: "missing", pattern: /\b(?:missing|nikhonj)\b|নিখোঁজ/iu }
];

export function hasLifeThreatKeyword(text: string): LifeThreatMatch {
  if (TRAPPED_RE.test(text) && (WATER_RISING_RE.test(text) || (ROOF_SURFACE_RE.test(text) && WATER_ANY_RE.test(text)))) {
    return { matched: true, label: "trapped + water rising" };
  }
  if (FIRE_RE.test(text) && PEOPLE_PRESENT_RE.test(text)) {
    return { matched: true, label: "fire with people" };
  }
  if (COLLAPSE_RE.test(text) && PEOPLE_PRESENT_RE.test(text)) {
    return { matched: true, label: "collapse with people inside" };
  }
  for (const entry of UNCONDITIONAL_LIFE_THREATS) {
    if (entry.pattern.test(text)) {
      return { matched: true, label: entry.label };
    }
  }
  return { matched: false, label: null };
}

export function responseTargetForUrgency(urgency: UrgencyLevel): ResponseTarget {
  return RESPONSE_TARGETS[urgency];
}

export function clampScoreToBand(score: number, urgency: UrgencyLevel): number {
  const band = SCORE_BANDS[urgency];
  return Math.max(band.min, Math.min(band.max, Math.round(score)));
}

export interface PrioritizerAiDecision {
  urgency: UrgencyLevel;
  priorityScore: number;
  reason: string;
}

export interface PriorityGuardrailInput {
  maskedText: string;
  report: ExtractedReport;
  vulnerableGroups: readonly VulnerableGroup[];
  aiDecision?: PrioritizerAiDecision | null;
  fallbackNote?: string;
}

export interface PriorityGuardrailResult {
  urgency: UrgencyLevel;
  priorityScore: number;
  responseTarget: ResponseTarget;
  reason: string;
  ruleNotes: string[];
}

function STUCK_OR_STRANDED_RE_CHECK(text: string): boolean {
  return /\b(?:stuck|stranded)\b/i.test(text) && ROOF_SURFACE_RE.test(text);
}

function raiseOneLevel(urgency: UrgencyLevel): UrgencyLevel {
  if (urgency === "medium") return "high";
  if (urgency === "high") return "critical";
  return urgency;
}

export function applyPriorityRules(input: PriorityGuardrailInput): PriorityGuardrailResult {
  const { maskedText, report, vulnerableGroups, aiDecision, fallbackNote } = input;
  const startingUrgency: UrgencyLevel = aiDecision ? aiDecision.urgency : report.urgency;
  let urgency: UrgencyLevel = startingUrgency;
  const ruleNotes: string[] = [];

  const isPrank = report.flags.includes("possible_prank");
  const isInjection = report.flags.includes("prompt_injection");
  const isNotEmergency = report.flags.includes("not_an_emergency");
  const lifeThreat = hasLifeThreatKeyword(maskedText);

  // a) Life-safety floor: unless flagged as prank or injection-only (no life threat)
  if (lifeThreat.matched && !isPrank) {
    if (urgency !== "critical") {
      urgency = "critical";
      ruleNotes.push(`life-safety floor: ${lifeThreat.label}`);
    }
  } else if (
    STUCK_OR_STRANDED_RE_CHECK(maskedText) &&
    !isPrank &&
    !isInjection &&
    (urgency === "low" || urgency === "medium")
  ) {
    urgency = "high";
    ruleNotes.push("high-risk floor: stranded on roof");
  }

  // b) Vulnerable bump: medium/high raised one level when not prank/injection/not_an_emergency
  if (
    vulnerableGroups.length > 0 &&
    (urgency === "medium" || urgency === "high") &&
    !isPrank &&
    !isInjection &&
    !isNotEmergency
  ) {
    const bumped = raiseOneLevel(urgency);
    if (bumped !== urgency) {
      urgency = bumped;
      ruleNotes.push(`vulnerable bump (${vulnerableGroups.join(", ")})`);
    }
  }

  // c) Manipulation ceiling: flagged prank or injection with no life threat -> max low
  if ((isPrank || isInjection) && !lifeThreat.matched) {
    if (urgency !== "low") {
      urgency = "low";
      ruleNotes.push("manipulation ceiling: flagged without life threat");
    }
  }

  // d) Priority score inside the level bands (+2 per person up to +10, +5 per vulnerable group)
  const band = SCORE_BANDS[urgency];
  const peopleBonus = Math.min(10, Math.max(0, report.peopleCount ?? 0) * 2);
  const vulnerableBonus = vulnerableGroups.length * 5;

  let priorityScore: number;
  if (aiDecision && urgency === aiDecision.urgency) {
    priorityScore = clampScoreToBand(
      Math.max(aiDecision.priorityScore, band.base + peopleBonus + vulnerableBonus),
      urgency
    );
  } else {
    priorityScore = clampScoreToBand(band.base + peopleBonus + vulnerableBonus, urgency);
  }

  let reason: string;
  if (aiDecision) {
    reason = aiDecision.reason.slice(0, 240);
  } else {
    const suffix = ruleNotes.length > 0 ? ` (${ruleNotes.join("; ")})` : "";
    reason = `${report.reason}${suffix}`.slice(0, 240);
  }

  if (fallbackNote && !ruleNotes.includes(fallbackNote)) {
    ruleNotes.unshift(fallbackNote);
  }

  return {
    urgency,
    priorityScore,
    responseTarget: responseTargetForUrgency(urgency),
    reason,
    ruleNotes
  };
}
