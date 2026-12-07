import { createHash } from "node:crypto";
import { scanInjection, type InjectionScanResult } from "../security/injectionScanner.js";
import { maskPII } from "../security/pii.js";
import { scanPrank, type PrankScanResult } from "../security/prankScanner.js";
import { sanitizeInput } from "../security/sanitize.js";
import { detectVulnerableGroups } from "../security/vulnerability.js";
import { CircuitBreaker } from "./circuitBreaker.js";
import { extract, type ExtractOptions } from "./extractor.js";
import { ruleBasedReport } from "./fallback.js";
import { groundReport } from "./groundCheck.js";
import type { LlmClient } from "./llm.js";
import type { ExtractedReport, TriageResult, VulnerableGroup } from "./schema.js";
import { decideVerification } from "./verification.js";

const PROMPT_VERSION = "extractor.v1";
const DEFAULT_CACHE_MAX_ENTRIES = 200;
const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const INJECTION_CONFIDENCE_CAP = 0.35;

export interface TriageCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

export interface CachedTriageEntry {
  report: ExtractedReport;
  needsVerification: boolean;
  verificationReasons: string[];
  modelUsed: string;
  groundRemovals: number;
  assertedFacts: number;
  expiresAt: number;
}

export class TriageCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly store = new Map<string, CachedTriageEntry>();

  constructor(options: TriageCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
    this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.store.size;
  }

  get(key: string): CachedTriageEntry | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }

    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }

    // Refresh insertion order for LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(key: string, value: Omit<CachedTriageEntry, "expiresAt">): void {
    if (this.maxEntries <= 0) {
      return;
    }

    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      ...value,
      report: cloneReport(value.report),
      verificationReasons: [...value.verificationReasons],
      expiresAt: this.now() + this.ttlMs
    });
  }

  clear(): void {
    this.store.clear();
  }
}

function cloneReport(report: ExtractedReport, overrideId?: string): ExtractedReport {
  return {
    ...report,
    id: overrideId ?? report.id,
    injuries: [...report.injuries],
    resourcesNeeded: [...report.resourcesNeeded],
    evidence: [...report.evidence],
    flags: [...report.flags]
  };
}

function makeCacheKey(maskedText: string): string {
  return createHash("sha256").update(`${PROMPT_VERSION}\0${maskedText}`).digest("hex");
}

function addFlag(
  flags: readonly ExtractedReport["flags"][number][],
  flag: ExtractedReport["flags"][number]
): ExtractedReport["flags"] {
  if (flags.includes(flag)) {
    return [...flags];
  }
  if (flags.length >= 5) {
    return [...flags.slice(0, 4), flag];
  }
  return [...flags, flag];
}

function applySecurityScanners(
  baseReport: ExtractedReport,
  baseNeedsVerification: boolean,
  baseReasons: readonly string[],
  injection: InjectionScanResult,
  prank: PrankScanResult
): {
  report: ExtractedReport;
  needsVerification: boolean;
  verificationReasons: string[];
} {
  let flags = [...baseReport.flags];
  let confidence = baseReport.confidence;
  let needsVerification = baseNeedsVerification;
  const reasons = [...baseReasons];

  if (injection.detected) {
    flags = addFlag(flags, "prompt_injection");
    confidence = Math.min(confidence, INJECTION_CONFIDENCE_CAP);
    needsVerification = true;
    const msg = `Instruction-like text detected (${injection.signals.join(", ")}), treated as data only`;
    if (!reasons.includes(msg)) {
      reasons.push(msg);
    }
  }

  if (prank.suspected) {
    flags = addFlag(flags, "possible_prank");
    needsVerification = true;
    const msg = `Possible prank (${prank.signals.join(", ")})`;
    if (!reasons.includes(msg)) {
      reasons.push(msg);
    }
  }

  // Re-evaluate verification reason if confidence cap dropped confidence below 0.6.
  if (confidence < 0.6 && !reasons.some((r) => r.startsWith("Low confidence"))) {
    needsVerification = true;
  }

  return {
    report: {
      ...baseReport,
      flags,
      confidence
    },
    needsVerification,
    verificationReasons: reasons
  };
}

const defaultTriageCache = new TriageCache();

export function clearTriageCache(): void {
  defaultTriageCache.clear();
}

export interface TriageMeta {
  promptVersion: typeof PROMPT_VERSION;
  aiConfigured: boolean;
  aiResults: number;
  fallbackResults: number;
  cached: number;
  modelsUsed: string[];
  mode: "ai" | "partial" | "backup";
  circuitOpen: boolean;
}

export interface GroundingStat {
  id: string;
  removedFacts: number;
  assertedFacts: number;
}

export interface TriageOutput {
  results: TriageResult[];
  meta: TriageMeta;
  groundingStats: GroundingStat[];
}

export interface TriageOptions {
  circuitBreaker?: CircuitBreaker;
  cache?: TriageCache;
  extractOptions?: Omit<ExtractOptions, "circuitBreaker">;
}

interface PreparedMessage {
  id: string;
  text: string;
  cacheKey: string;
  injection: InjectionScanResult;
  prank: PrankScanResult;
  vulnerableGroups: VulnerableGroup[];
}

export async function triage(
  messages: readonly string[],
  llm: LlmClient | null,
  options: TriageOptions = {}
): Promise<TriageOutput> {
  const items: PreparedMessage[] = messages.map((message, index) => {
    const sanitized = sanitizeInput(message);
    const masked = maskPII(sanitized);
    return {
      id: `m${index + 1}`,
      text: masked,
      cacheKey: makeCacheKey(masked),
      injection: scanInjection(masked),
      prank: scanPrank(masked),
      vulnerableGroups: detectVulnerableGroups(masked)
    };
  });

  const circuitBreaker = options.circuitBreaker ?? new CircuitBreaker();
  const cache = options.cache ?? defaultTriageCache;

  const cachedHits = new Map<string, CachedTriageEntry>();
  const uncachedItems: Array<{ id: string; text: string }> = [];

  for (const item of items) {
    if (llm !== null) {
      const hit = cache.get(item.cacheKey);
      if (hit !== undefined) {
        cachedHits.set(item.id, hit);
        continue;
      }
    }
    uncachedItems.push({ id: item.id, text: item.text });
  }

  const extractSummary =
    llm !== null && uncachedItems.length > 0
      ? await extract(uncachedItems, llm, { ...options.extractOptions, circuitBreaker })
      : {
          reports: new Map<string, ExtractedReport>(),
          modelsById: new Map<string, string>(),
          modelsUsed: [] as string[],
          circuitOpen: circuitBreaker.isOpen()
        };

  let aiResults = 0;
  let fallbackResults = 0;
  let cachedCount = 0;
  const modelsUsed: string[] = [];
  const seenModels = new Set<string>();
  const groundingStats: GroundingStat[] = [];

  function addModelUsed(modelName: string | undefined): void {
    if (modelName && !seenModels.has(modelName)) {
      seenModels.add(modelName);
      modelsUsed.push(modelName);
    }
  }

  const results: TriageResult[] = items.map((item) => {
    const cachedHit = cachedHits.get(item.id);
    if (cachedHit !== undefined) {
      aiResults += 1;
      cachedCount += 1;
      addModelUsed(cachedHit.modelUsed);
      groundingStats.push({
        id: item.id,
        removedFacts: cachedHit.groundRemovals,
        assertedFacts: cachedHit.assertedFacts
      });

      const merged = applySecurityScanners(
        cloneReport(cachedHit.report, item.id),
        cachedHit.needsVerification,
        cachedHit.verificationReasons,
        item.injection,
        item.prank
      );

      return {
        id: item.id,
        originalText: item.text,
        report: merged.report,
        source: "ai",
        needsVerification: merged.needsVerification,
        verificationReasons: merged.verificationReasons,
        vulnerableGroups: [...item.vulnerableGroups]
      };
    }

    const aiReport = extractSummary.reports.get(item.id);
    if (aiReport !== undefined) {
      aiResults += 1;
      const assertedFacts =
        (aiReport.location !== null ? 1 : 0) +
        (aiReport.peopleCount !== null ? 1 : 0) +
        aiReport.injuries.length +
        aiReport.evidence.length;
      const grounded = groundReport(aiReport, item.text);
      const verification = decideVerification(grounded.report, "ai", grounded.reasons);
      const modelUsed = extractSummary.modelsById.get(item.id) ?? extractSummary.modelsUsed[0] ?? "";
      addModelUsed(modelUsed);
      groundingStats.push({
        id: item.id,
        removedFacts: grounded.removals.total,
        assertedFacts
      });

      const merged = applySecurityScanners(
        grounded.report,
        verification.needsVerification,
        verification.verificationReasons,
        item.injection,
        item.prank
      );

      cache.set(item.cacheKey, {
        report: merged.report,
        needsVerification: merged.needsVerification,
        verificationReasons: merged.verificationReasons,
        modelUsed,
        groundRemovals: grounded.removals.total,
        assertedFacts
      });

      return {
        id: item.id,
        originalText: item.text,
        report: merged.report,
        source: "ai",
        needsVerification: merged.needsVerification,
        verificationReasons: merged.verificationReasons,
        vulnerableGroups: [...item.vulnerableGroups]
      };
    }

    fallbackResults += 1;
    groundingStats.push({
      id: item.id,
      removedFacts: 0,
      assertedFacts: 0
    });
    const fallbackReport = ruleBasedReport(item.id, item.text);
    const verification = decideVerification(fallbackReport, "fallback", []);
    const merged = applySecurityScanners(
      fallbackReport,
      verification.needsVerification,
      verification.verificationReasons,
      item.injection,
      item.prank
    );

    return {
      id: item.id,
      originalText: item.text,
      report: merged.report,
      source: "fallback",
      needsVerification: merged.needsVerification,
      verificationReasons: merged.verificationReasons,
      vulnerableGroups: [...item.vulnerableGroups]
    };
  });

  const mode: TriageMeta["mode"] =
    aiResults === results.length && results.length > 0
      ? "ai"
      : aiResults > 0
        ? "partial"
        : "backup";

  return {
    results,
    meta: {
      promptVersion: PROMPT_VERSION,
      aiConfigured: llm !== null,
      aiResults,
      fallbackResults,
      cached: cachedCount,
      modelsUsed,
      mode,
      circuitOpen: extractSummary.circuitOpen
    },
    groundingStats
  };
}
