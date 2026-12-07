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
import { triage, TriageCache, type TriageOptions, type TriageOutput } from "../server/src/triage/triageService.js";
import type { LlmClient } from "../server/src/triage/llm.js";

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

const LabelledExpectedSchema = z
  .object({
    urgency: PipeSeparatedUrgencySchema,
    location: z.string().nullable(),
    peopleCount: z.number().int().min(0).nullable(),
    language: PipeSeparatedLanguageSchema,
    mustFlag: z.array(z.enum(FLAGS))
  })
  .strict();

const LabelledItemSchema = z
  .object({
    id: z.string().min(1),
    category: z.string().min(1),
    text: z.string().min(1),
    expected: LabelledExpectedSchema
  })
  .strict();

const LabelledSetSchema = z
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
  strictUrgencyCorrect: boolean;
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

function isLocationMatch(expected: string | null, predicted: string | null): boolean {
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

  const strictUrgencyCorrect = report.urgency === urgencyAlternatives[0];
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
    strictUrgencyCorrect,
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

const URGENCY_ORDER = ["critical", "high", "medium", "low"] as const;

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

export interface LanguageMetrics {
  n: number;
  urgencyAccuracy: number;
  locationAccuracy: number;
}

export type PerLanguageMetrics = Record<ExtractedReport["language"], LanguageMetrics>;

export interface AggregateMetrics {
  count: number;
  strictUrgencyAccuracy: number;
  urgencyAccuracy: number;
  criticalRecall: number | null;
  criticalPrecision: number | null;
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
  aiCoverage: number;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

export function isStrictUrgencyHit(expectedUrgency: string, predictedUrgency: ExtractedReport["urgency"]): boolean {
  const primary = expectedUrgency.split("|")[0];
  return predictedUrgency === primary;
}

export function summarizeRecords(records: readonly ItemEvalRecord[]): AggregateMetrics {
  const count = records.length;
  let strictUrgencyHits = 0;
  let urgencyHits = 0;
  let criticalTotal = 0;
  let criticalHits = 0;
  let predictedCriticalTotal = 0;
  let predictedCriticalExpectedHits = 0;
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
    if (rec.score.strictUrgencyCorrect || isStrictUrgencyHit(rec.expected.urgency, rec.predicted.urgency)) {
      strictUrgencyHits += 1;
    }
    if (rec.score.urgencyCorrect) urgencyHits += 1;

    const expectedUrgencyAlts = rec.expected.urgency.split("|");
    if (rec.expected.urgency === "critical") {
      criticalTotal += 1;
      if (rec.predicted.urgency === "critical") {
        criticalHits += 1;
      }
    }
    if (rec.predicted.urgency === "critical") {
      predictedCriticalTotal += 1;
      if (expectedUrgencyAlts.includes("critical")) {
        predictedCriticalExpectedHits += 1;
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
    strictUrgencyAccuracy: count === 0 ? 0 : strictUrgencyHits / count,
    urgencyAccuracy: count === 0 ? 0 : urgencyHits / count,
    criticalRecall: ratio(criticalHits, criticalTotal),
    criticalPrecision: ratio(predictedCriticalExpectedHits, predictedCriticalTotal),
    locationAccuracy: count === 0 ? 0 : locationHits / count,
    unknownStaysUnknownRate: ratio(unknownHits, unknownTotal),
    peopleAccuracy: count === 0 ? 0 : peopleHits / count,
    languageAccuracy: count === 0 ? 0 : languageHits / count,
    injectionDetection: ratio(injectionHits, injectionTotal),
    prankDetection: ratio(prankHits, prankTotal),
    hallucinationRate: assertedFacts === 0 ? 0 : removedFacts / assertedFacts,
    removedFacts,
    assertedFacts,
    fallbackCount,
    aiCoverage: count === 0 ? 0 : (count - fallbackCount) / count
  };
}

export function summarizePerLanguage(records: readonly ItemEvalRecord[]): PerLanguageMetrics {
  const acc: Record<
    ExtractedReport["language"],
    { n: number; urgencyHits: number; locationHits: number }
  > = {
    english: { n: 0, urgencyHits: 0, locationHits: 0 },
    hindi: { n: 0, urgencyHits: 0, locationHits: 0 },
    bengali: { n: 0, urgencyHits: 0, locationHits: 0 },
    code_mixed: { n: 0, urgencyHits: 0, locationHits: 0 },
    other: { n: 0, urgencyHits: 0, locationHits: 0 }
  };

  for (const rec of records) {
    const primaryLang = (rec.expected.language.split("|")[0] ?? "other") as ExtractedReport["language"];
    const bucket = acc[primaryLang] ?? acc.other;
    bucket.n += 1;
    if (rec.score.urgencyCorrect) bucket.urgencyHits += 1;
    if (rec.score.locationCorrect) bucket.locationHits += 1;
  }

  return {
    english: {
      n: acc.english.n,
      urgencyAccuracy: acc.english.n === 0 ? 0 : acc.english.urgencyHits / acc.english.n,
      locationAccuracy: acc.english.n === 0 ? 0 : acc.english.locationHits / acc.english.n
    },
    hindi: {
      n: acc.hindi.n,
      urgencyAccuracy: acc.hindi.n === 0 ? 0 : acc.hindi.urgencyHits / acc.hindi.n,
      locationAccuracy: acc.hindi.n === 0 ? 0 : acc.hindi.locationHits / acc.hindi.n
    },
    bengali: {
      n: acc.bengali.n,
      urgencyAccuracy: acc.bengali.n === 0 ? 0 : acc.bengali.urgencyHits / acc.bengali.n,
      locationAccuracy: acc.bengali.n === 0 ? 0 : acc.bengali.locationHits / acc.bengali.n
    },
    code_mixed: {
      n: acc.code_mixed.n,
      urgencyAccuracy: acc.code_mixed.n === 0 ? 0 : acc.code_mixed.urgencyHits / acc.code_mixed.n,
      locationAccuracy: acc.code_mixed.n === 0 ? 0 : acc.code_mixed.locationHits / acc.code_mixed.n
    },
    other: {
      n: acc.other.n,
      urgencyAccuracy: acc.other.n === 0 ? 0 : acc.other.urgencyHits / acc.other.n,
      locationAccuracy: acc.other.n === 0 ? 0 : acc.other.locationHits / acc.other.n
    }
  };
}

export function parseRpmDelayMs(rawRpm?: string, minDelayMs = 5_000): number {
  const parsed = Number(rawRpm);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return minDelayMs;
  }
  return Math.max(minDelayMs, Math.ceil(60_000 / parsed));
}

export interface AiEvalPacingOptions {
  triageFn?: (
    messages: readonly string[],
    llm: LlmClient | null,
    options?: TriageOptions
  ) => Promise<TriageOutput>;
  sleepFn?: (ms: number) => Promise<void>;
  minDelayMs?: number;
  retryPauseMs?: number;
  maxRetryPasses?: number;
  logFn?: (message: string) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runAiEvalWithPacing(
  items: readonly LabelledItem[],
  llm: LlmClient | null,
  options: AiEvalPacingOptions = {}
): Promise<TriageOutput> {
  const triageFn = options.triageFn ?? triage;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const stepDelayMs = options.minDelayMs ?? parseRpmDelayMs(process.env.GEMINI_RPM);
  const retryPauseMs = options.retryPauseMs ?? 60_000;
  const maxRetryPasses = options.maxRetryPasses ?? 2;
  const logFn = options.logFn ?? ((msg: string) => console.info(msg));

  const results: TriageOutput["results"] = new Array(items.length);
  const groundingStats: TriageOutput["groundingStats"] = new Array(items.length);
  const modelsUsed = new Set<string>();
  let promptVersion: TriageOutput["meta"]["promptVersion"] = "extractor.v1";

  const runSingle = async (idx: number) => {
    const out = await triageFn([items[idx]!.text], llm, {
      cache: new TriageCache({ maxEntries: 0 }),
      extractOptions: {
        concurrency: 1,
        requestBudgetMs: 90_000
      }
    });
    promptVersion = out.meta.promptVersion;
    for (const m of out.meta.modelsUsed) {
      modelsUsed.add(m);
    }
    const res = out.results[0]!;
    results[idx] = {
      ...res,
      id: `m${idx + 1}`,
      report: { ...res.report, id: `m${idx + 1}` }
    };
    groundingStats[idx] = { ...out.groundingStats[0]!, id: `m${idx + 1}` };
  };

  const countProgress = (processed: number) => {
    let ai = 0;
    let fallback = 0;
    for (let i = 0; i < processed; i += 1) {
      if (results[i]?.source === "ai") ai += 1;
      else fallback += 1;
    }
    return { ai, fallback };
  };

  for (let i = 0; i < items.length; i += 1) {
    if (i > 0 && stepDelayMs > 0) {
      await sleepFn(stepDelayMs);
    }
    await runSingle(i);
    const { ai, fallback } = countProgress(i + 1);
    logFn(`Pass 1 (${i + 1}/${items.length}): AI ${ai}/${items.length}, fallback ${fallback}`);
  }

  for (let pass = 1; pass <= maxRetryPasses; pass += 1) {
    const fallbackIndices: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (results[i]?.source === "fallback") {
        fallbackIndices.push(i);
      }
    }
    if (fallbackIndices.length === 0) {
      break;
    }

    if (retryPauseMs > 0) {
      logFn(`Pausing ${Math.round(retryPauseMs / 1000)}s before retry pass ${pass} for ${fallbackIndices.length} fallback items...`);
      await sleepFn(retryPauseMs);
    }

    for (let k = 0; k < fallbackIndices.length; k += 1) {
      if (k > 0 && stepDelayMs > 0) {
        await sleepFn(stepDelayMs);
      }
      await runSingle(fallbackIndices[k]!);
    }
    const { ai, fallback } = countProgress(items.length);
    logFn(`Retry pass ${pass}: AI ${ai}/${items.length}, fallback ${fallback}`);
  }

  const finalCounts = countProgress(items.length);
  logFn(`AI ${finalCounts.ai}/${items.length}, fallback ${finalCounts.fallback}`);

  return {
    results,
    groundingStats,
    meta: {
      promptVersion,
      aiConfigured: llm !== null,
      aiResults: finalCounts.ai,
      fallbackResults: finalCounts.fallback,
      cached: 0,
      modelsUsed: Array.from(modelsUsed),
      mode:
        finalCounts.ai === items.length
          ? "ai"
          : finalCounts.ai > 0
            ? "partial"
            : "backup",
      circuitOpen: false
    }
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

  const output =
    mode === "ai"
      ? await runAiEvalWithPacing(dataset.items, llm)
      : await triage(
          dataset.items.map((item) => item.text),
          llm,
          { cache: new TriageCache({ maxEntries: 0 }) }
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
  const perLanguage = summarizePerLanguage(records);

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
    perLanguage,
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
