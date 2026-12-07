import type { ExtractedReport } from "./schema.js";

const NUMBER_WORDS: Readonly<Record<number, readonly string[]>> = {
  0: ["zero", "shunya", "shunno"],
  1: ["one", "ek", "एक", "এক"],
  2: ["two", "do", "dui", "du", "दो", "দুই", "দু"],
  3: ["three", "teen", "tin", "तीन", "তিন"],
  4: ["four", "char", "chaar", "चार", "চার"],
  5: ["five", "paanch", "panch", "pach", "पांच", "पाँच", "পাঁচ"],
  6: ["six", "chhe", "chhah", "choy", "chhoy", "छह", "छः", "ছয়", "ছয়"],
  7: ["seven", "saat", "sat", "सात", "সাত"],
  8: ["eight", "aath", "aat", "at", "आठ", "আট"],
  9: ["nine", "nau", "noy", "नौ", "নয়", "নয়"],
  10: ["ten", "das", "dosh", "दस", "দশ"],
  11: ["eleven"],
  12: ["twelve"],
  13: ["thirteen"],
  14: ["fourteen"],
  15: ["fifteen"],
  16: ["sixteen"],
  17: ["seventeen"],
  18: ["eighteen"],
  19: ["nineteen"],
  20: ["twenty"]
};

const DEVANAGARI_ZERO = 0x0966;
const BENGALI_ZERO = 0x09e6;

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - DEVANAGARI_ZERO))
    .replace(/[\u09E6-\u09EF]/g, (ch) => String(ch.charCodeAt(0) - BENGALI_ZERO));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasNumberInText(count: number, originalText: string): boolean {
  const normalizedText = normalizeWhitespace(originalText);
  const digitNormalized = normalizeDigits(normalizedText);
  const digitRegex = new RegExp(`(?<!\\d)${count}(?!\\d)`);
  if (digitRegex.test(digitNormalized)) {
    return true;
  }

  const words = NUMBER_WORDS[count];
  if (!words) {
    return false;
  }

  return words.some((word) => {
    const wordRegex = new RegExp(
      `(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(word)}(?:jon|jan|জন)?(?![\\p{L}\\p{M}\\p{N}])`,
      "iu"
    );
    return wordRegex.test(normalizedText);
  });
}

export interface GroundingRemovals {
  location: boolean;
  peopleCount: boolean;
  injuries: number;
  evidence: number;
  total: number;
}

export interface GroundCheckResult {
  report: ExtractedReport;
  reasons: string[];
  removals: GroundingRemovals;
}

export function groundReport(report: ExtractedReport, originalText: string): GroundCheckResult {
  const normalizedOriginal = normalizeWhitespace(originalText);
  const reasons: string[] = [];

  let locationRemoved = false;
  let location = report.location;
  if (location !== null) {
    const normalizedLocation = normalizeWhitespace(location);
    if (!normalizedLocation || !normalizedOriginal.includes(normalizedLocation)) {
      location = null;
      locationRemoved = true;
      reasons.push("location not found in message");
    }
  }

  let injuriesRemoved = 0;
  const injuries = report.injuries.filter((phrase) => {
    const normalizedPhrase = normalizeWhitespace(phrase);
    const keep = normalizedPhrase.length > 0 && normalizedOriginal.includes(normalizedPhrase);
    if (!keep) {
      injuriesRemoved += 1;
    }
    return keep;
  });

  let evidenceRemoved = 0;
  const evidence = report.evidence.filter((quote) => {
    const normalizedQuote = normalizeWhitespace(quote);
    const keep = normalizedQuote.length > 0 && normalizedOriginal.includes(normalizedQuote);
    if (!keep) {
      evidenceRemoved += 1;
    }
    return keep;
  });

  if (injuriesRemoved > 0 || evidenceRemoved > 0) {
    reasons.push("removed unsupported detail");
  }

  let peopleRemoved = false;
  let peopleCount = report.peopleCount;
  if (peopleCount !== null && !hasNumberInText(peopleCount, normalizedOriginal)) {
    peopleCount = null;
    peopleRemoved = true;
    reasons.push("people count not found in message");
  }

  const total =
    (locationRemoved ? 1 : 0) +
    (peopleRemoved ? 1 : 0) +
    injuriesRemoved +
    evidenceRemoved;

  return {
    report: {
      ...report,
      location,
      peopleCount,
      injuries,
      evidence
    },
    reasons,
    removals: {
      location: locationRemoved,
      peopleCount: peopleRemoved,
      injuries: injuriesRemoved,
      evidence: evidenceRemoved,
      total
    }
  };
}
