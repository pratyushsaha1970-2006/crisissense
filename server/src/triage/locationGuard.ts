import { matchPlace } from "../knowledge/gazetteer.js";
import type { ExtractedReport, TraceEntry } from "./schema.js";

export const VAGUE_LOCATION_FILLER_WORDS: readonly string[] = [
  "the",
  "a",
  "an",
  "my",
  "our",
  "your",
  "this",
  "that",
  "near",
  "at",
  "in",
  "to",
  "from",
  "here",
  "there",
  "side",
  "area",
  "zone",
  "place",
  "spot",
  "location",
  "house",
  "home",
  "ghar",
  "bari",
  "basa",
  "gaon",
  "gram",
  "village",
  "town",
  "city",
  "road",
  "river",
  "water",
  "flood",
  "flooded",
  "our village",
  "amader",
  "hamara",
  "mera",
  "amar",
  "এখানে",
  "আমাদের",
  "বাড়ি",
  "বাড়ি",
  "গ্রাম",
  "यहाँ",
  "यहां",
  "हमारे",
  "घर",
  "गांव",
  "गाँव"
] as const;

const FILLER_WORD_SET: ReadonlySet<string> = new Set(
  VAGUE_LOCATION_FILLER_WORDS.flatMap((entry) =>
    entry
      .normalize("NFC")
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token.length > 0)
  )
);

export interface LocationGuardResult {
  report: ExtractedReport;
  removed: boolean;
  traceEntry: TraceEntry | null;
}

function addInsufficientInfoFlag(
  flags: readonly ExtractedReport["flags"][number][]
): ExtractedReport["flags"] {
  if (flags.includes("insufficient_info")) {
    return [...flags];
  }
  if (flags.length < 5) {
    return [...flags, "insufficient_info"];
  }
  return [...flags.slice(0, 4), "insufficient_info"];
}

/**
 * Clears vague/non-specific location strings (such as "flood zone", "my house",
 * "our village", "আমাদের গ্রাম") while keeping any location that matches the
 * gazetteer or retains at least one specific word or landmark.
 */
export function guardVagueLocation(report: ExtractedReport): LocationGuardResult {
  if (report.location === null) {
    return { report, removed: false, traceEntry: null };
  }

  // Never clear a location that matches a gazetteer place.
  if (matchPlace(report.location) !== null) {
    return { report, removed: false, traceEntry: null };
  }

  const normalized = report.location
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, " ")
    .trim();

  const remainingTokens = normalized
    .split(/\s+/)
    .filter((token) => token.length > 0 && !FILLER_WORD_SET.has(token));

  if (remainingTokens.length > 0) {
    return { report, removed: false, traceEntry: null };
  }

  const note = `Guard · vague location removed: '${report.location}'`;
  return {
    report: {
      ...report,
      location: null,
      flags: addInsufficientInfoFlag(report.flags)
    },
    removed: true,
    traceEntry: {
      agent: "Guardrail",
      version: "v1",
      source: "rules",
      note
    }
  };
}
