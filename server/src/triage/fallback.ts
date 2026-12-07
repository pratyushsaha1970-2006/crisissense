import { findPlaceInText } from "../knowledge/gazetteer.js";
import type { ExtractedReport } from "./schema.js";

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;
const BENGALI_REGEX = /[\u0980-\u09FF]/;

const DEVANAGARI_ZERO = 0x0966;
const BENGALI_ZERO = 0x09e6;

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  ek: 1,
  एक: 1,
  এক: 1,
  two: 2,
  do: 2,
  dui: 2,
  du: 2,
  दो: 2,
  দুই: 2,
  দু: 2,
  three: 3,
  teen: 3,
  tin: 3,
  तीन: 3,
  তিন: 3,
  four: 4,
  char: 4,
  chaar: 4,
  चार: 4,
  চার: 4,
  five: 5,
  paanch: 5,
  panch: 5,
  pach: 5,
  पांच: 5,
  पाँच: 5,
  পাঁচ: 5,
  six: 6,
  chhe: 6,
  chhah: 6,
  choy: 6,
  chhoy: 6,
  छह: 6,
  छः: 6,
  ছয়: 6,
  ছয়: 6,
  seven: 7,
  saat: 7,
  sat: 7,
  सात: 7,
  সাত: 7,
  eight: 8,
  aath: 8,
  aat: 8,
  at: 8,
  आठ: 8,
  আট: 8,
  nine: 9,
  nau: 9,
  noy: 9,
  नौ: 9,
  নয়: 9,
  নয়: 9,
  ten: 10,
  das: 10,
  dosh: 10,
  दस: 10,
  দশ: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20
};

const COUNT_UNITS = [
  "people",
  "persons",
  "log",
  "लोग",
  "jon",
  "জন",
  "जन",
  "fishermen",
  "fisherman",
  "crew",
  "workers",
  "worker",
  "मज़दूरों",
  "मजदूरों",
  "मज़दूर",
  "কর্মী",
  "members",
  "family",
  "families",
  "children",
  "kids",
  "boys",
  "men",
  "women"
] as const;

const INJURY_PHRASE_RE =
  /(?<![\p{L}\p{M}\p{N}])(?:bleeding|injured|fracture|snake\s*bite|fits|seizures?|burns?|rokto|chot|ghayal|रक्त|खून|খুন|রক্ত)(?![\p{L}\p{M}\p{N}])/giu;

const NEGATION_RE =
  /\b(?:nobody\s+injured|no\s+one\s+hurt|no\s+injuries|koi\s+ghayal\s+nahi|keu\s+ahoto\s+noy)\b/iu;
const STATUS_UPDATE_RE =
  /\b(?:under\s+control|rain\s+stopped|roads?\s+clear|just\s+informing)\b/iu;

const ROAD_BLOCKED_CAUSE_RE =
  /(?:\b(?:tree\s+fell|tree\s+fallen|fallen\s+tree|pole\s+fell|pole\s+fallen|ped\s+gir\s+gaya|gaach\s+poreche|roads?\s+blocked)\b|पेड़\s*गिर|গাছ\s*পড়)/iu;
const MEDICAL_TRANSPORT_CONTEXT_RE = /\b(?:ambulance|hospital)\b/iu;

const FLOOD_CAMP_RE = /\bflood\s+(?:relief\s+)?camp\b/gi;
const RELIEF_WATER_FOOD_RE = /\b(?:food|khana|khabar|ration|drinking\s+water|peene\s+ka\s+pani|shelter|ors|food\s+packets?)\b/iu;

export const LANGUAGE_MARKERS = {
  bengali: [
    "ache",
    "achi",
    "atke",
    "amader",
    "amar",
    "barite",
    "jol",
    "khub",
    "hobe",
    "jon",
    "chai",
    "pathan",
    "taratari",
    "kothay",
    "bhenge",
    "geche",
    "poreche",
    "hoyeche",
    "korchi",
    "bachao"
  ],
  hindi: [
    "hai",
    "hain",
    "nahi",
    "mein",
    "ke",
    "ka",
    "ki",
    "paas",
    "bachao",
    "log",
    "gaya",
    "gayi",
    "pani",
    "madad",
    "jaldi",
    "ghar",
    "raha",
    "rahe",
    "kripya"
  ],
  englishCommon: [
    "water",
    "help",
    "people",
    "need",
    "near",
    "road",
    "please",
    "house",
    "flood",
    "trapped",
    "boat"
  ]
} as const;

const PLACE_SUFFIXES = [
  "hospital road",
  "refinery gate",
  "bus stand",
  "block office",
  "township",
  "station",
  "market",
  "school",
  "coast",
  "dock",
  "ghat"
] as const;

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
  "pregnant",
  "missing",
  "washed away",
  "capsized",
  "nikhonj",
  "not returned",
  "no radio contact"
] as const;

const HIGH_KEYWORDS = [
  "injured",
  "chot",
  "elderly",
  "buro",
  "sick",
  "water rising",
  "jal dhuke",
  "fits",
  "seizure",
  "convulsion",
  "insulin",
  "oxygen",
  "dialysis",
  "concentrator",
  "ventilator",
  "live wire",
  "sparks",
  "electric pole fallen"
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
const SEIZURE_NATIVE_RE = /\b(?:fits|seizure|convulsion)\b|খিঁচুনি|दौरा/iu;
const CHILD_OR_NO_HOSPITAL_RE =
  /\b(?:baby|babies|child|children|kids|kid|bachha|bachcha|shishu)\b|cannot\s+reach\s+(?:the\s+)?hospital|বাচ্চা|শিশু|बच्चा|बच्चे/iu;
const ELECTRIC_HAZARD_NATIVE_RE =
  /\b(?:live\s+wire|wires?\s+(?:on\s+)?(?:the\s+)?road|sparks?|electric\s+pole\s+fallen)\b|तार|चिंगारी|बिजली\s+का\s+खंभा|তার/iu;
const ELECTRIC_CONTACT_OR_INJURY_RE =
  /\b(?:touch(?:ed|ing)?|electrocut(?:ed|ion)|shock|injured|injury|chot|burn(?:ed|t|s)?)\b|करंट|झटका/iu;

const BOAT_CAPSIZED_STRICT_RE = /\b(?:capsized|naav\s+palat|nauka\s+palat|boat\s+ulte|boats?\s+not\s+returned)\b|নৌকা|नाव\s*पलट/iu;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - DEVANAGARI_ZERO))
    .replace(/[\u09E6-\u09EF]/g, (ch) => String(ch.charCodeAt(0) - BENGALI_ZERO));
}

export function detectLanguage(text: string): ExtractedReport["language"] {
  const hasDevanagari = DEVANAGARI_REGEX.test(text);
  const hasBengali = BENGALI_REGEX.test(text);
  const latinWords = text.toLowerCase().match(/\b[a-z]+\b/g) ?? [];

  if (hasBengali || hasDevanagari) {
    if (hasBengali && hasDevanagari) {
      return "code_mixed";
    }
    const englishWordCount = latinWords.filter((word) => word.length >= 2).length;
    if (englishWordCount >= 2) {
      return "code_mixed";
    }
    return hasBengali ? "bengali" : "hindi";
  }

  const wordSet = new Set(latinWords);
  const bengaliCount = LANGUAGE_MARKERS.bengali.filter((word) => wordSet.has(word)).length;
  const hindiCount = LANGUAGE_MARKERS.hindi.filter((word) => wordSet.has(word)).length;

  if (bengaliCount >= 2 && hindiCount >= 2) {
    return "code_mixed";
  }

  if (bengaliCount >= 2 && hindiCount < 2) {
    const englishCommonCount = LANGUAGE_MARKERS.englishCommon.filter((word) =>
      wordSet.has(word)
    ).length;
    return englishCommonCount >= 3 ? "code_mixed" : "bengali";
  }

  if (hindiCount >= 2 && bengaliCount < 2) {
    const englishCommonCount = LANGUAGE_MARKERS.englishCommon.filter((word) =>
      wordSet.has(word)
    ).length;
    return englishCommonCount >= 3 ? "code_mixed" : "hindi";
  }

  const nonSpace = text.replace(/\s+/g, "");
  const asciiLetters = (nonSpace.match(/[a-zA-Z]/g) ?? []).length;
  if (nonSpace.length > 0 && asciiLetters > 0 && asciiLetters / nonSpace.length >= 0.5) {
    return "english";
  }

  return "other";
}

function extractLocation(text: string): string | null {
  const baseAlias = findPlaceInText(text);
  if (baseAlias === null) {
    return null;
  }

  const nfcText = text.normalize("NFC");
  const suffixPattern = PLACE_SUFFIXES.map((s) => s.replace(/\s+/g, "\\s+")).join("|");
  const locationPattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(baseAlias)}(?:\\s+(?:${suffixPattern}))?(?![\\p{L}\\p{M}\\p{N}])`,
    "iu"
  );
  const match = locationPattern.exec(nfcText);
  return match?.[0] ? match[0].replace(/\s+/g, " ").trim() : baseAlias;
}

const NUMBER_WORD_KEYS = Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length);
const UNIT_PATTERN = COUNT_UNITS.map(escapeRegExp).join("|");
const NUM_WORD_PATTERN = NUMBER_WORD_KEYS.map(escapeRegExp).join("|");

const SPACED_COUNT_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}\\-])((?:[\\d\u0966-\u096F\u09E6-\u09EF]+)|(?:${NUM_WORD_PATTERN}))((?:\\s+[^\\s,.;:!?]+){0,2}\\s+(?:${UNIT_PATTERN}))(?![\\p{L}\\p{M}\\p{N}])`,
  "giu"
);
const GLUED_COUNT_RE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}])((?:${NUM_WORD_PATTERN})(?:jon|jan|জন))(?![\\p{L}\\p{M}\\p{N}])`,
  "giu"
);
const AGE_CONTEXT_RE = /^\s*(?:years?|yrs?|yo|bochor|বছর|saal|साल)\b/iu;

function parseNumericToken(raw: string): number | null {
  const normalized = normalizeDigits(raw.trim().toLowerCase());
  if (/^\d+$/.test(normalized)) {
    const val = Number.parseInt(normalized, 10);
    return Number.isInteger(val) && val >= 0 && val <= 100000 ? val : null;
  }
  const wordVal = NUMBER_WORDS[normalized];
  return wordVal !== undefined ? wordVal : null;
}

function extractPeopleCountWithSpan(text: string): { count: number | null; span: string | null } {
  const nfcText = text.normalize("NFC");

  SPACED_COUNT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SPACED_COUNT_RE.exec(nfcText)) !== null) {
    const numToken = match[1]!;
    const tail = match[2]!;
    if (AGE_CONTEXT_RE.test(tail)) {
      continue;
    }
    const val = parseNumericToken(numToken);
    if (val !== null) {
      return { count: val, span: match[0] };
    }
  }

  GLUED_COUNT_RE.lastIndex = 0;
  const glued = GLUED_COUNT_RE.exec(nfcText);
  if (glued) {
    const strippedWord = glued[1]!.replace(/(?:jon|jan|জন)$/iu, "");
    const val = parseNumericToken(strippedWord);
    if (val !== null) {
      return { count: val, span: glued[0] };
    }
  }

  return { count: null, span: null };
}

function extractInjuries(text: string, hasInjuryNegation: boolean): string[] {
  const nfcText = text.normalize("NFC");
  const injuries: string[] = [];
  const seen = new Set<string>();
  INJURY_PHRASE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INJURY_PHRASE_RE.exec(nfcText)) !== null) {
    const phrase = match[0];
    const lower = phrase.toLowerCase();
    // Skip negated injury words like "nobody injured", "no injuries", or "no bleeding".
    const prefixWindow = nfcText.slice(Math.max(0, match.index - 24), match.index).toLowerCase();
    const locallyNegated = /\b(?:nobody|no\s+one|no|not|koi|keu)\s+$/.test(prefixWindow);
    if (locallyNegated || (hasInjuryNegation && (lower === "injured" || lower === "ghayal" || lower === "chot"))) {
      continue;
    }
    if (!seen.has(lower)) {
      seen.add(lower);
      injuries.push(phrase);
    }
  }

  return injuries;
}

function findKeywordMatchesWithSpans(
  nfcText: string,
  keywords: readonly string[]
): Array<{ keyword: string; span: string }> {
  const hits: Array<{ keyword: string; span: string }> = [];
  for (const keyword of keywords) {
    const pattern = new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "i");
    const m = pattern.exec(nfcText);
    if (m?.[0]) {
      hits.push({ keyword, span: m[0] });
    }
  }
  return hits;
}

function inferResources(
  text: string,
  injuries: readonly string[],
  isNegatedOrStatusOnly: boolean
): ExtractedReport["resourcesNeeded"] {
  if (isNegatedOrStatusOnly) {
    return [];
  }

  const out: ExtractedReport["resourcesNeeded"] = [];
  const add = (res: ExtractedReport["resourcesNeeded"][number]) => {
    if (!out.includes(res) && out.length < 8) {
      out.push(res);
    }
  };

  const cleanedForWater = text.replace(FLOOD_CAMP_RE, " ");
  const hasWaterWord =
    /\b(?:water\s+rising|water\s+entering|jol|jal|pani|dube|drowning|capsized|flood|river|trawler|boat|boat\s+ulte)\b|জল|নৌকা|पानी|नाव|बाढ़/iu.test(
      cleanedForWater
    );
  const hasBoatRescueSignal =
    /\b(?:trapped|stuck|stranded|atke|phanse|roof|chad|chhat|missing|nikhoj|nikhonj|not\s+returned|no\s+radio\s+contact|capsized|drowning|dube|beh\s+gaya|cannot\s+reach|send\s+(?:a\s+)?boat|boat\s+chai|boat\s+ulte|naav\s+palat|nauka\s+palat)\b|फंसे|आठके|আটকে|ছাদে|নিখোঁজ|लापता/iu.test(
      text
    );
  if (hasWaterWord && hasBoatRescueSignal) {
    add("rescue_boat");
  } else if (hasWaterWord) {
    add("evacuation");
  }
  if (
    injuries.length > 0 ||
    /\b(?:ambulance|bleeding|rokto|unconscious|behosh|breathing|saans|labour|snake\s*bite|chot|injured)\b|রক্ত|खून/iu.test(
      text
    )
  ) {
    add("ambulance");
  }
  if (/\b(?:insulin|oxygen|dialysis|concentrator|ventilator|diabetic|medicine|oshudh)\b/i.test(text)) {
    add("medical_team");
  }
  if (/\b(?:fire|aag|collapse|collapsed|bhenge|deyal|chemical|gas|ped\s+gir)\b|आग|आगुन|ঢह|चिंगारी|केमिकल/iu.test(text)) {
    add("fire_service");
  }
  if (/\b(?:stuck|stranded|trapped|atke|phanse)\b|আটকে|फंसे/iu.test(text)) {
    add("evacuation");
  }
  if (ELECTRIC_HAZARD_NATIVE_RE.test(text) || /\bpower\s+cut\b/i.test(text)) {
    add("power_restoration");
  }
  if (/\b(?:missing|laapata|lapata|nikhonj|not\s+returned|no\s+radio\s+contact)\b|নিখোঁজ|लापता/iu.test(text)) {
    add("police");
  }
  if (/\b(?:drinking\s+water|peene\s+ka\s+pani)\b/i.test(text)) {
    add("drinking_water");
  }
  if (/\b(?:food|khana|khabar|ration|ors)\b/i.test(text)) {
    add("food");
  }
  if (/\b(?:shelter|sone\s+ki\s+jagah)\b/i.test(text)) {
    add("shelter");
  }

  return out;
}

export function ruleBasedReport(id: string, text: string): ExtractedReport {
  const nfcText = text.normalize("NFC");
  const normalizedText = nfcText.trim().replace(/\s+/g, " ").toLowerCase();

  const injuryNegationMatch = NEGATION_RE.exec(nfcText);
  const statusUpdateMatch = STATUS_UPDATE_RE.exec(nfcText);
  const hasNegationOrStatus = injuryNegationMatch !== null || statusUpdateMatch !== null;

  let criticalHits = findKeywordMatchesWithSpans(nfcText, CRITICAL_KEYWORDS);
  let highHits = findKeywordMatchesWithSpans(nfcText, HIGH_KEYWORDS);
  const mediumHits = findKeywordMatchesWithSpans(nfcText, MEDIUM_KEYWORDS);

  // Negation / resolution updates cancel injury and fire life-safety matches.
  if (hasNegationOrStatus) {
    criticalHits = criticalHits.filter((h) => h.keyword !== "fire" && h.keyword !== "aag");
    highHits = highHits.filter((h) => h.keyword !== "injured" && h.keyword !== "chot");
  }

  // Only treat boat-related capsizing (`boat ulte geche`, `naav palat`) as boat_capsized critical match.
  if (!hasNegationOrStatus && BOAT_CAPSIZED_STRICT_RE.test(nfcText)) {
    if (!criticalHits.some((h) => h.keyword === "capsized")) {
      const m = BOAT_CAPSIZED_STRICT_RE.exec(nfcText);
      if (m?.[0]) {
        criticalHits.push({ keyword: "boat capsized", span: m[0] });
      }
    }
  }

  const stuckOnRoof =
    STUCK_OR_STRANDED_RE.test(normalizedText) && ROOF_SURFACE_RE.test(normalizedText);
  if (stuckOnRoof) {
    const span = STUCK_OR_STRANDED_RE.exec(nfcText)?.[0] ?? "stuck";
    if (WATER_PRESENT_RE.test(normalizedText)) {
      criticalHits.push({ keyword: "stuck on roof + water", span });
    } else {
      highHits.push({ keyword: "stuck on roof", span });
    }
  }

  const seizureMatch = SEIZURE_NATIVE_RE.exec(nfcText);
  if (seizureMatch?.[0]) {
    if (CHILD_OR_NO_HOSPITAL_RE.test(nfcText)) {
      criticalHits.push({ keyword: "seizure + child/no hospital", span: seizureMatch[0] });
    } else if (!highHits.some((h) => h.keyword === seizureMatch[0].toLowerCase())) {
      highHits.push({ keyword: "seizure", span: seizureMatch[0] });
    }
  }

  const electricMatch = ELECTRIC_HAZARD_NATIVE_RE.exec(nfcText);
  if (electricMatch?.[0]) {
    if (!hasNegationOrStatus && ELECTRIC_CONTACT_OR_INJURY_RE.test(nfcText)) {
      criticalHits.push({ keyword: "live electricity + injury/contact", span: electricMatch[0] });
    } else {
      highHits.push({ keyword: "live electricity", span: electricMatch[0] });
    }
  }

  const roadBlockedMatch = ROAD_BLOCKED_CAUSE_RE.exec(nfcText);
  if (roadBlockedMatch?.[0] && MEDICAL_TRANSPORT_CONTEXT_RE.test(nfcText)) {
    highHits.push({ keyword: "road blocked + medical access", span: roadBlockedMatch[0] });
  }

  const location = extractLocation(text);
  const { count: peopleCount, span: countSpan } = extractPeopleCountWithSpan(text);
  const injuries = extractInjuries(text, injuryNegationMatch !== null);
  for (const injurySpan of injuries) {
    if (!hasNegationOrStatus) {
      const lowerInj = injurySpan.toLowerCase();
      if (lowerInj === "bleeding" || lowerInj === "rokto" || lowerInj === "snake bite") {
        if (!criticalHits.some((h) => h.span.toLowerCase() === lowerInj)) {
          criticalHits.push({ keyword: lowerInj, span: injurySpan });
        }
      }
    }
  }

  let urgency: ExtractedReport["urgency"] = "low";
  if (criticalHits.length > 0) {
    urgency = "critical";
  } else if (highHits.length > 0) {
    urgency = "high";
  } else if (mediumHits.length > 0) {
    urgency = "medium";
  }

  // Relief-only ceiling for messages requesting food/water/shelter without higher-tier hazards.
  const onlyReliefMatches =
    criticalHits.length === 0 &&
    highHits.length === 0 &&
    (mediumHits.length > 0 || RELIEF_WATER_FOOD_RE.test(nfcText));
  if (onlyReliefMatches && (urgency === "high" || urgency === "critical")) {
    urgency = "medium";
  }

  // Negation / status updates cap urgency at medium, and status-update-only becomes low.
  const flags: ExtractedReport["flags"] = [];
  if (hasNegationOrStatus) {
    if (urgency === "critical" || urgency === "high") {
      urgency = "medium";
    }
    const remainingEmergency = criticalHits.length > 0 || highHits.length > 0 || mediumHits.length > 0;
    if (!remainingEmergency && statusUpdateMatch !== null) {
      urgency = "low";
      flags.push("not_an_emergency");
    }
  }

  const allMatches = [...criticalHits, ...highHits, ...mediumHits];
  if (allMatches.length === 0 && !hasNegationOrStatus) {
    flags.push("insufficient_info");
  }

  const resourcesNeeded = inferResources(
    nfcText,
    injuries,
    flags.includes("not_an_emergency")
  );

  // Build verbatim grounded evidence array (max 6)
  const evidence: string[] = [];
  const seenEvidence = new Set<string>();
  const pushEvidence = (raw: string | null | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > 200) return;
    const key = trimmed.toLowerCase();
    if (seenEvidence.has(key)) return;
    if (evidence.length >= 6) return;
    // Verify verbatim containment before keeping so groundCheck removes nothing.
    const normOrig = nfcText.trim().replace(/\s+/g, " ").toLowerCase();
    const normSpan = trimmed.replace(/\s+/g, " ").toLowerCase();
    if (normOrig.includes(normSpan)) {
      seenEvidence.add(key);
      evidence.push(trimmed);
    }
  };

  pushEvidence(location);
  pushEvidence(countSpan);
  for (const inj of injuries) pushEvidence(inj);
  for (const h of allMatches) pushEvidence(h.span);
  pushEvidence(injuryNegationMatch?.[0]);
  pushEvidence(statusUpdateMatch?.[0]);

  const matchedSummary =
    allMatches.length > 0
      ? allMatches.map((m) => m.keyword).join(", ")
      : injuryNegationMatch?.[0] ?? statusUpdateMatch?.[0] ?? "none";
  const reason = `AI unavailable, rule-based estimate: matched ${matchedSummary}`.slice(0, 240);

  return {
    id,
    language: detectLanguage(text),
    location,
    peopleCount,
    injuries,
    resourcesNeeded,
    urgency,
    confidence: 0.3,
    reason,
    evidence,
    flags
  };
}
