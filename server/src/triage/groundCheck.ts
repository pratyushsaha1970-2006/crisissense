import type { ExtractedReport } from "./schema.js";

const NUMBER_WORDS: Readonly<Record<number, readonly string[]>> = {
  0: ["zero", "shunya", "shunno"],
  1: ["one", "ek"],
  2: ["two", "do", "dui"],
  3: ["three", "teen", "tin"],
  4: ["four", "char", "chaar"],
  5: ["five", "paanch", "panch", "pach"],
  6: ["six", "chhe", "chhah", "choy", "chhoy"],
  7: ["seven", "saat", "sat"],
  8: ["eight", "aath", "aat", "at"],
  9: ["nine", "nau", "noy"],
  10: ["ten", "das", "dosh"]
};

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasPeopleCountInText(count: number, normalizedText: string): boolean {
  const digitRegex = new RegExp(`(?<!\\d)${count}(?!\\d)`);
  if (digitRegex.test(normalizedText)) {
    return true;
  }

  const words = NUMBER_WORDS[count];
  if (!words) {
    return false;
  }

  return words.some((word) => {
    const wordRegex = new RegExp(`\\b${escapeRegExp(word)}\\b`, "i");
    return wordRegex.test(normalizedText);
  });
}

export interface GroundCheckResult {
  report: ExtractedReport;
  reasons: string[];
}

export function groundReport(report: ExtractedReport, originalText: string): GroundCheckResult {
  const normalizedOriginal = normalizeWhitespace(originalText);
  const reasons: string[] = [];

  let location = report.location;
  if (location !== null) {
    const normalizedLocation = normalizeWhitespace(location);
    if (!normalizedLocation || !normalizedOriginal.includes(normalizedLocation)) {
      location = null;
      reasons.push("location not found in message");
    }
  }

  let removedDetail = false;

  const injuries = report.injuries.filter((phrase) => {
    const normalizedPhrase = normalizeWhitespace(phrase);
    const keep = normalizedPhrase.length > 0 && normalizedOriginal.includes(normalizedPhrase);
    if (!keep) {
      removedDetail = true;
    }
    return keep;
  });

  const evidence = report.evidence.filter((quote) => {
    const normalizedQuote = normalizeWhitespace(quote);
    const keep = normalizedQuote.length > 0 && normalizedOriginal.includes(normalizedQuote);
    if (!keep) {
      removedDetail = true;
    }
    return keep;
  });

  if (removedDetail) {
    reasons.push("removed unsupported detail");
  }

  let peopleCount = report.peopleCount;
  if (peopleCount !== null && !hasPeopleCountInText(peopleCount, normalizedOriginal)) {
    peopleCount = null;
    reasons.push("people count not found in message");
  }

  return {
    report: {
      ...report,
      location,
      peopleCount,
      injuries,
      evidence
    },
    reasons
  };
}
