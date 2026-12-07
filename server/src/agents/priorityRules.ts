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
  { label: "missing at sea", pattern: /\b(?:not\s+returned|no\s+radio\s+contact)\b/i },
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

const SEIZURE_RE = /\b(?:fits|seizure|convulsion)\b|খিঁচুনি|दौरा/iu;
const CHILD_PRESENT_RE =
  /\b(?:baby|babies|child|children|kids|kid|boy|boys|girl|girls|bachha|bachcha|shishu)\b|বাচ্চা|শিশু|बच्चा|बच्चे/iu;
const CANNOT_REACH_HOSPITAL_RE = /\bcannot\s+reach\s+(?:the\s+)?hospital\b/i;

const LIVE_ELECTRICITY_RE =
  /\b(?:live\s+wire|wires?\s+(?:on\s+)?(?:the\s+)?road|sparks?|electric\s+pole\s+fallen)\b|तार|चिंगारी|बिजली\s+का\s+खंभा|তার/iu;
const ELECTRIC_CONTACT_OR_INJURY_RE =
  /\b(?:touch(?:ed|ing)?|electrocut(?:ed|ion)|shock|injured|injury|chot|burn(?:ed|t|s)?)\b|करंट|झटका/iu;

const MEDICAL_DEPENDENCY_RE =
  /\b(?:insulin|oxygen|dialysis|concentrator|ventilator)\b/i;

const ROAD_BLOCKED_CAUSE_RE =
  /(?:\b(?:tree\s+fell|tree\s+fallen|fallen\s+tree|pole\s+fell|pole\s+fallen|ped\s+gir\s+gaya|gaach\s+poreche|roads?\s+blocked)\b|पेड़\s*गिर|গাছ\s*পড়)/iu;
const MEDICAL_ACCESS_RE = /\b(?:ambulance|hospital)\b/iu;

const INJURY_NEGATION_RE =
  /\b(?:nobody\s+injured|no\s+one\s+hurt|no\s+injuries|koi\s+ghayal\s+nahi|keu\s+ahoto\s+noy)\b/iu;
const STATUS_RESOLUTION_RE =
  /\b(?:under\s+control|rain\s+stopped|roads?\s+clear|just\s+informing)\b/iu;
const RELIEF_KEYWORDS_RE =
  /\b(?:food|khana|khabar|ration|drinking\s+water|peene\s+ka\s+pani|shelter|ors|food\s+packets?)\b/iu;

function detectNegationPhrase(text: string): string | null {
  return INJURY_NEGATION_RE.exec(text)?.[0] ?? STATUS_RESOLUTION_RE.exec(text)?.[0] ?? null;
}

export function hasLifeThreatKeyword(text: string): LifeThreatMatch {
  const negated = detectNegationPhrase(text) !== null;

  if (TRAPPED_RE.test(text) && (WATER_RISING_RE.test(text) || (ROOF_SURFACE_RE.test(text) && WATER_ANY_RE.test(text)))) {
    return { matched: true, label: "trapped + water rising" };
  }
  if (!negated && FIRE_RE.test(text) && PEOPLE_PRESENT_RE.test(text)) {
    return { matched: true, label: "fire with people" };
  }
  if (COLLAPSE_RE.test(text) && PEOPLE_PRESENT_RE.test(text)) {
    return { matched: true, label: "collapse with people inside" };
  }
  if (
    SEIZURE_RE.test(text) &&
    (CHILD_PRESENT_RE.test(text) || CANNOT_REACH_HOSPITAL_RE.test(text))
  ) {
    return { matched: true, label: "seizure with child or hospital inaccessible" };
  }
  if (!negated && LIVE_ELECTRICITY_RE.test(text) && ELECTRIC_CONTACT_OR_INJURY_RE.test(text)) {
    return { matched: true, label: "live electricity contact or injury" };
  }
  for (const entry of UNCONDITIONAL_LIFE_THREATS) {
    if (negated && entry.label === "heavy bleeding") {
      continue;
    }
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
  const negationPhrase = detectNegationPhrase(maskedText);
  const lifeThreat = hasLifeThreatKeyword(maskedText);

  if (negationPhrase !== null) {
    ruleNotes.push(`negation: ${negationPhrase}`);
  }

  // a) Life-safety floor: unless flagged as prank or injection-only (no life threat)
  let medicalDepFloorApplied = false;
  let highRiskSignalMatched = false;
  if (lifeThreat.matched && !isPrank && negationPhrase === null) {
    if (urgency !== "critical") {
      urgency = "critical";
      ruleNotes.push(`life-safety floor: ${lifeThreat.label}`);
    }
  } else if (!isPrank && !isInjection && negationPhrase === null) {
    if (STUCK_OR_STRANDED_RE_CHECK(maskedText)) {
      highRiskSignalMatched = true;
      if (urgency === "low" || urgency === "medium") {
        urgency = "high";
        ruleNotes.push("high-risk floor: stranded on roof");
      }
    } else if (SEIZURE_RE.test(maskedText)) {
      highRiskSignalMatched = true;
      if (urgency === "low" || urgency === "medium") {
        urgency = "high";
        ruleNotes.push("high-risk floor: seizure");
      }
    } else if (LIVE_ELECTRICITY_RE.test(maskedText)) {
      highRiskSignalMatched = true;
      if (urgency === "low" || urgency === "medium") {
        urgency = "high";
        ruleNotes.push("high-risk floor: live electricity hazard");
      }
    } else if (MEDICAL_DEPENDENCY_RE.test(maskedText)) {
      highRiskSignalMatched = true;
      if (urgency === "low" || urgency === "medium") {
        urgency = "high";
        medicalDepFloorApplied = true;
        ruleNotes.push("high-risk floor: medical dependency");
      }
    } else if (ROAD_BLOCKED_CAUSE_RE.test(maskedText) && MEDICAL_ACCESS_RE.test(maskedText)) {
      highRiskSignalMatched = true;
      if (urgency === "low" || urgency === "medium") {
        urgency = "high";
        ruleNotes.push("high-risk floor: road blocked for ambulance/hospital");
      }
    }
  }

  // Relief-only ceiling (no life-threat, no high-risk hazard, no injuries -> cap at medium before vulnerable bump)
  const isReliefOnly =
    RELIEF_KEYWORDS_RE.test(maskedText) &&
    !lifeThreat.matched &&
    !highRiskSignalMatched &&
    report.injuries.length === 0 &&
    !STUCK_OR_STRANDED_RE_CHECK(maskedText) &&
    !SEIZURE_RE.test(maskedText) &&
    !LIVE_ELECTRICITY_RE.test(maskedText) &&
    !MEDICAL_DEPENDENCY_RE.test(maskedText);
  if (isReliefOnly && (urgency === "high" || urgency === "critical") && negationPhrase === null) {
    urgency = "medium";
    ruleNotes.push("relief-only ceiling");
  }

  // b) Vulnerable bump: medium/high raised one level when not prank/injection/not_an_emergency/negated.
  // Skip double-bumping when medical_dependency was already elevated solely by the medical dependency rule.
  const onlyMedicalDependencyGroup =
    vulnerableGroups.length === 1 && vulnerableGroups[0] === "medical_dependency";
  const skipDoubleMedicalDepBump =
    onlyMedicalDependencyGroup &&
    (medicalDepFloorApplied || (!aiDecision && MEDICAL_DEPENDENCY_RE.test(maskedText)));

  if (
    vulnerableGroups.length > 0 &&
    (urgency === "medium" || urgency === "high") &&
    !isPrank &&
    !isInjection &&
    !isNotEmergency &&
    negationPhrase === null &&
    !skipDoubleMedicalDepBump
  ) {
    const bumped = raiseOneLevel(urgency);
    if (bumped !== urgency) {
      urgency = bumped;
      ruleNotes.push(`vulnerable bump (${vulnerableGroups.join(", ")})`);
    }
  }

  // Negation / resolution ceiling: cap urgency at medium when negated/status update.
  if (negationPhrase !== null && (urgency === "critical" || urgency === "high")) {
    urgency = "medium";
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
