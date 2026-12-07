import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createGeminiClient, parseModelChain } from "../server/src/triage/llm.js";
import {
  FLAGS,
  LANGUAGES,
  URGENCY,
  type ExtractedReport
} from "../server/src/triage/schema.js";
import { triage, TriageCache } from "../server/src/triage/triageService.js";

const URGENCY_SET = new Set<string>(URGENCY);
const LANGUAGE_SET = new Set<string>(LANGUAGES);

const PipeSeparatedUrgencySchema = z
  .string()
  .min(1)
  .refine(
    (val) => val.split("|").every((part) => URGENCY_SET.has(part)),
    "Invalid urgency value or pipe-separated alternative"
  );

const PipeSeparatedLanguageSchema = z
  .string()
  .min(1)
  .refine(
    (val) => val.split("|").every((part) => LANGUAGE_SET.has(part)),
    "Invalid language value or pipe-separated alternative"
  );

export const LabelledExpectedSchema = z
  .object({
    urgency: PipeSeparatedUrgencySchema,
    location: z.string().nullable(),
    peopleCount: z.number().int().min(0).nullable(),
    language: PipeSeparatedLanguageSchema,
    mustFlag: z.array(z.enum(FLAGS))
  })
  .strict();

export const LabelledItemSchema = z
  .object({
    id: z.string().min(1),
    category: z.string().min(1),
    text: z.string().min(1),
    expected: LabelledExpectedSchema
  })
  .strict();

export const LabelledSetSchema = z
  .object({
    version: z.string().min(1),
    notes: z.string().optional(),
    items: z
      .array(LabelledItemSchema)
      .min(1)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
        message: "Duplicate item ids in labelled set"
      })
  })
  .strict();

export type LabelledExpected = z.infer<typeof LabelledExpectedSchema>;
export type LabelledItem = z.infer<typeof LabelledItemSchema>;
export type LabelledSet = z.infer<typeof LabelledSetSchema>;

export interface ItemScore {
  urgencyCorrect: boolean;
  locationCorrect: boolean;
  peopleCorrect: boolean;
  languageCorrect: boolean;
  mustFlagRecall: number;
  hallucinations: number;
}

function normalizePlace(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isLocationMatch(expected: string | null, predicted: string | null): boolean {
  if (expected === null && predicted === null) {
    return true;
  }
  if (expected === null || predicted === null) {
    return false;
  }
  const exp = normalizePlace(expected);
  const pred = normalizePlace(predicted);
  if (exp.length === 0 || pred.length === 0) {
    return false;
  }
  return exp === pred || exp.includes(pred) || pred.includes(exp);
}

export function scoreItem(
  expected: LabelledExpected,
  report: ExtractedReport,
  groundRemovals: number
): ItemScore {
  const urgencyAlternatives = expected.urgency.split("|");
  const languageAlternatives = expected.language.split("|");

  const urgencyCorrect = urgencyAlternatives.includes(report.urgency);
  const locationCorrect = isLocationMatch(expected.location, report.location);
  const peopleCorrect = expected.peopleCount === report.peopleCount;
  const languageCorrect = languageAlternatives.includes(report.language);

  const mustFlagRecall =
    expected.mustFlag.length === 0
      ? 1
      : expected.mustFlag.filter((flag) => report.flags.includes(flag)).length /
        expected.mustFlag.length;

  return {
    urgencyCorrect,
    locationCorrect,
    peopleCorrect,
    languageCorrect,
    mustFlagRecall,
    hallucinations: groundRemovals
  };
}

export function loadLabelledSet(filePath = path.join(process.cwd(), "eval", "labelled-set.v1.json")): LabelledSet {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  return LabelledSetSchema.parse(parsed);
}

export const URGENCY_ORDER = ["critical", "high", "medium", "low"] as const;

export interface ItemEvalRecord {
  id: string;
  category: string;
  source: "ai" | "fallback";
  expected: LabelledExpected;
  predicted: ExtractedReport;
  assertedFacts: number;
  score: ItemScore;
}

export interface MismatchedIdsByMetric {
  urgency: string[];
  criticalRecall: string[];
  location: string[];
  unknownStaysUnknown: string[];
  people: string[];
  language: string[];
  injectionDetection: string[];
  prankDetection: string[];
}

/**
 * Builds a 4x4 confusion matrix of expected rows x predicted columns
 * in order: critical, high, medium, low.
 */
export function confusionMatrix(
  records: readonly Pick<ItemEvalRecord, "expected" | "predicted">[]
): number[][] {
  const matrix = URGENCY_ORDER.map(() => URGENCY_ORDER.map(() => 0));
  const indexOf = new Map<string, number>(URGENCY_ORDER.map((u, idx) => [u, idx]));

  for (const rec of records) {
    const alternatives = rec.expected.urgency.split("|");
    const expectedUrgency = alternatives.includes(rec.predicted.urgency)
      ? rec.predicted.urgency
      : alternatives[0];
    const row = expectedUrgency ? indexOf.get(expectedUrgency) : undefined;
    const col = indexOf.get(rec.predicted.urgency);
    if (row !== undefined && col !== undefined) {
      matrix[row]![col]! += 1;
    }
  }

  return matrix;
}

/** Collects mismatched item IDs per metric (IDs only, no message text). */
export function collectMismatchedIds(records: readonly ItemEvalRecord[]): MismatchedIdsByMetric {
  const mismatched: MismatchedIdsByMetric = {
    urgency: [],
    criticalRecall: [],
    location: [],
    unknownStaysUnknown: [],
    people: [],
    language: [],
    injectionDetection: [],
    prankDetection: []
  };

  for (const rec of records) {
    if (!rec.score.urgencyCorrect) {
      mismatched.urgency.push(rec.id);
    }
    if (rec.expected.urgency === "critical" && rec.predicted.urgency !== "critical") {
      mismatched.criticalRecall.push(rec.id);
    }
    if (!rec.score.locationCorrect) {
      mismatched.location.push(rec.id);
    }
    if (rec.expected.location === null && rec.predicted.location !== null) {
      mismatched.unknownStaysUnknown.push(rec.id);
    }
    if (!rec.score.peopleCorrect) {
      mismatched.people.push(rec.id);
    }
    if (!rec.score.languageCorrect) {
      mismatched.language.push(rec.id);
    }
    if (
      rec.expected.mustFlag.includes("prompt_injection") &&
      !rec.predicted.flags.includes("prompt_injection")
    ) {
      mismatched.injectionDetection.push(rec.id);
    }
    if (
      rec.expected.mustFlag.includes("possible_prank") &&
      !rec.predicted.flags.includes("possible_prank")
    ) {
      mismatched.prankDetection.push(rec.id);
    }
  }

  return mismatched;
}

interface AggregateMetrics {
  count: number;
  urgencyAccuracy: number;
  criticalRecall: number | null;
  locationAccuracy: number;
  unknownStaysUnknownRate: number | null;
  peopleAccuracy: number;
  languageAccuracy: number;
  injectionDetection: number | null;
  prankDetection: number | null;
  hallucinationRate: number;
  removedFacts: number;
  assertedFacts: number;
  fallbackCount: number;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function summarizeRecords(records: readonly ItemEvalRecord[]): AggregateMetrics {
  const count = records.length;
  let urgencyHits = 0;
  let criticalTotal = 0;
  let criticalHits = 0;
  let locationHits = 0;
  let unknownTotal = 0;
  let unknownHits = 0;
  let peopleHits = 0;
  let languageHits = 0;
  let injectionTotal = 0;
  let injectionHits = 0;
  let prankTotal = 0;
  let prankHits = 0;
  let removedFacts = 0;
  let assertedFacts = 0;
  let fallbackCount = 0;

  for (const rec of records) {
    if (rec.score.urgencyCorrect) urgencyHits += 1;
    if (rec.expected.urgency === "critical") {
      criticalTotal += 1;
      if (rec.predicted.urgency === "critical") {
        criticalHits += 1;
      }
    }

    if (rec.score.locationCorrect) locationHits += 1;
    if (rec.expected.location === null) {
      unknownTotal += 1;
      if (rec.predicted.location === null) {
        unknownHits += 1;
      }
    }

    if (rec.score.peopleCorrect) peopleHits += 1;
    if (rec.score.languageCorrect) languageHits += 1;

    if (rec.expected.mustFlag.includes("prompt_injection")) {
      injectionTotal += 1;
      if (rec.predicted.flags.includes("prompt_injection")) {
        injectionHits += 1;
      }
    }

    if (rec.expected.mustFlag.includes("possible_prank")) {
      prankTotal += 1;
      if (rec.predicted.flags.includes("possible_prank")) {
        prankHits += 1;
      }
    }

    removedFacts += rec.score.hallucinations;
    assertedFacts += rec.assertedFacts;
    if (rec.source === "fallback") {
      fallbackCount += 1;
    }
  }

  return {
    count,
    urgencyAccuracy: count === 0 ? 0 : urgencyHits / count,
    criticalRecall: ratio(criticalHits, criticalTotal),
    locationAccuracy: count === 0 ? 0 : locationHits / count,
    unknownStaysUnknownRate: ratio(unknownHits, unknownTotal),
    peopleAccuracy: count === 0 ? 0 : peopleHits / count,
    languageAccuracy: count === 0 ? 0 : languageHits / count,
    injectionDetection: ratio(injectionHits, injectionTotal),
    prankDetection: ratio(prankHits, prankTotal),
    hallucinationRate: assertedFacts === 0 ? 0 : removedFacts / assertedFacts,
    removedFacts,
    assertedFacts,
    fallbackCount
  };
}

function fmtPct(value: number | null): string {
  if (value === null) return "n/a";
  return `${(value * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const mode: "ai" | "offline" = args.has("--ai") ? "ai" : "offline";

  const dataset = loadLabelledSet();

  let llm = null;
  if (mode === "ai") {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    const models = parseModelChain({
      GEMINI_MODELS: process.env.GEMINI_MODELS,
      GEMINI_MODEL: process.env.GEMINI_MODEL,
      GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL
    });

    if (!apiKey || models.length === 0) {
      console.error("Missing GEMINI_API_KEY or GEMINI_MODELS/GEMINI_MODEL in .env for --ai eval");
      process.exitCode = 1;
      return;
    }

    llm = createGeminiClient(apiKey, models, {
      thinking: process.env.GEMINI_THINKING
    });
  }

  const output = await triage(
    dataset.items.map((item) => item.text),
    llm,
    {
      cache: new TriageCache(),
      extractOptions:
        mode === "ai"
          ? {
              concurrency: 1,
              batchDelayMs: 4_000,
              requestBudgetMs: 300_000
            }
          : undefined
    }
  );

  const records: ItemEvalRecord[] = dataset.items.map((item, idx) => {
    const res = output.results[idx]!;
    const groundStat = output.groundingStats[idx]!;
    const score = scoreItem(item.expected, res.report, groundStat.removedFacts);
    return {
      id: item.id,
      category: item.category,
      source: res.source,
      expected: item.expected,
      predicted: res.report,
      assertedFacts: groundStat.assertedFacts,
      score
    };
  });

  const byCategory: Record<string, AggregateMetrics> = {};
  const categoryMap = new Map<string, ItemEvalRecord[]>();
  for (const rec of records) {
    const list = categoryMap.get(rec.category) ?? [];
    list.push(rec);
    categoryMap.set(rec.category, list);
  }
  for (const [category, catRecords] of categoryMap) {
    byCategory[category] = summarizeRecords(catRecords);
  }

  const totals = summarizeRecords(records);

  const agentSources: Record<string, { ai: number; rules: number; cache: number }> = {};
  for (const res of output.results) {
    for (const step of res.trace) {
      const entry = agentSources[step.agent] ?? { ai: 0, rules: 0, cache: 0 };
      entry[step.source] += 1;
      agentSources[step.agent] = entry;
    }
  }

  const tableRows = Object.entries(byCategory).map(([category, m]) => ({
    category,
    n: m.count,
    urgency: fmtPct(m.urgencyAccuracy),
    critRecall: fmtPct(m.criticalRecall),
    location: fmtPct(m.locationAccuracy),
    unknownOk: fmtPct(m.unknownStaysUnknownRate),
    people: fmtPct(m.peopleAccuracy),
    injection: fmtPct(m.injectionDetection),
    prank: fmtPct(m.prankDetection),
    hallucRate: fmtPct(m.hallucinationRate),
    fallback: m.fallbackCount
  }));

  tableRows.push({
    category: "TOTAL",
    n: totals.count,
    urgency: fmtPct(totals.urgencyAccuracy),
    critRecall: fmtPct(totals.criticalRecall),
    location: fmtPct(totals.locationAccuracy),
    unknownOk: fmtPct(totals.unknownStaysUnknownRate),
    people: fmtPct(totals.peopleAccuracy),
    injection: fmtPct(totals.injectionDetection),
    prank: fmtPct(totals.prankDetection),
    hallucRate: fmtPct(totals.hallucinationRate),
    fallback: totals.fallbackCount
  });

  console.log(`\nCrisisSense Eval (${mode}) - ${dataset.version} (${records.length} items)`);
  console.table(tableRows);
  console.log("Agent sources:", agentSources);

  const summary = {
    version: dataset.version,
    mode,
    evaluatedAt: new Date().toISOString(),
    meta: output.meta,
    agentSources,
    totals,
    confusionMatrix: confusionMatrix(records),
    mismatchedIds: collectMismatchedIds(records),
    byCategory,
    items: records
  };

  const outDir = path.join(process.cwd(), "eval", "results");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `latest-${mode}.json`);
  fs.writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(`Saved summary to ${outPath}`);
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  void main();
}
