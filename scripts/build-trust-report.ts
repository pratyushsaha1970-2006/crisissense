import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { confusionMatrix, type ItemEvalRecord } from "./eval.js";

export interface TrustReportTotals {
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

export interface TrustReportEntry {
  version: string;
  evaluatedAt: string;
  mode: "ai" | "offline";
  modelsUsed: string[];
  count: number;
  totals: TrustReportTotals;
  confusionMatrix: number[][];
  fallbackCount: number;
}

export interface TrustReport {
  offline: TrustReportEntry | null;
  ai: TrustReportEntry | null;
}

export interface EvalResultInput {
  version: string;
  evaluatedAt: string;
  mode: "ai" | "offline";
  meta?: {
    modelsUsed?: string[];
  };
  totals: TrustReportTotals;
  confusionMatrix?: number[][];
  items?: ItemEvalRecord[];
}

export function extractTrustReportEntry(raw: EvalResultInput | null): TrustReportEntry | null {
  if (!raw) {
    return null;
  }

  const matrix =
    Array.isArray(raw.confusionMatrix) && raw.confusionMatrix.length === 4
      ? raw.confusionMatrix.map((row) => [...row])
      : Array.isArray(raw.items)
        ? confusionMatrix(raw.items)
        : [
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0]
          ];

  return {
    version: raw.version,
    evaluatedAt: raw.evaluatedAt,
    mode: raw.mode,
    modelsUsed: [...(raw.meta?.modelsUsed ?? [])],
    count: raw.totals.count,
    totals: { ...raw.totals },
    confusionMatrix: matrix,
    fallbackCount: raw.totals.fallbackCount
  };
}

export function buildTrustReport(
  offlineRaw: EvalResultInput | null,
  aiRaw: EvalResultInput | null
): TrustReport {
  return {
    offline: extractTrustReportEntry(offlineRaw),
    ai: extractTrustReportEntry(aiRaw)
  };
}

function readJsonIfExists(filePath: string): EvalResultInput | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const text = fs.readFileSync(filePath, "utf8");
  return JSON.parse(text) as EvalResultInput;
}

export function writeTrustReportFile(rootDir: string = process.cwd()): TrustReport {
  const resultsDir = path.join(rootDir, "eval", "results");
  const offlineRaw = readJsonIfExists(path.join(resultsDir, "latest-offline.json"));
  const aiRaw = readJsonIfExists(path.join(resultsDir, "latest-ai.json"));

  const report = buildTrustReport(offlineRaw, aiRaw);

  const outPath = path.join(rootDir, "client", "src", "data", "trust-report.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return report;
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = writeTrustReportFile();
  console.log(
    `Built client/src/data/trust-report.json (offline=${report.offline ? report.offline.count : "null"}, ai=${report.ai ? report.ai.count : "null"})`
  );
}
