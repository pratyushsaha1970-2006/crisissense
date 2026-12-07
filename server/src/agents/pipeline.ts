import { createHash } from "node:crypto";
import { matchPlace } from "../knowledge/gazetteer.js";
import { scanInjection, type InjectionScanResult } from "../security/injectionScanner.js";
import { maskPII } from "../security/pii.js";
import { scanPrank, type PrankScanResult } from "../security/prankScanner.js";
import { sanitizeInput } from "../security/sanitize.js";
import { detectVulnerableGroups } from "../security/vulnerability.js";
import { CircuitBreaker } from "../triage/circuitBreaker.js";
import { ruleBasedReport } from "../triage/fallback.js";
import { groundReport } from "../triage/groundCheck.js";
import { guardVagueLocation } from "../triage/locationGuard.js";
import type { LlmClient } from "../triage/llm.js";
import type {
  ExtractedReport,
  KnownIncident,
  PlaceRef,
  ResourceSuggestion,
  ResponseTarget,
  TraceEntry,
  TriageResult,
  VulnerableGroup
} from "../triage/schema.js";
import { decideVerification } from "../triage/verification.js";
import { run as runAuditor } from "./auditor.js";
import { run as runDeduper, type DeduperItemInput } from "./deduper.js";
import { run as runExtractor, type ExtractOptions } from "./extractor.js";
import {
  BOAT_GUARDRAIL_TRACE,
  applyExtractorBoatGuardrail,
  applyPlannerBoatGuardrail
} from "./guardrails.js";
import { run as runPlanner } from "./planner.js";
import { run as runPrioritizer } from "./prioritizer.js";

const PROMPT_VERSION = "extractor.v2";
const DEFAULT_CACHE_MAX_ENTRIES = 200;
const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_REQUEST_BUDGET_MS = 55_000;
const MIN_REMAINING_FOR_AGENT_AI_MS = 12_000;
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
  priorityScore: number;
  responseTarget: ResponseTarget;
  place: PlaceRef | null;
  suggestions: ResourceSuggestion[];
  trace: TraceEntry[];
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
      place: value.place ? { ...value.place } : null,
      suggestions: value.suggestions.map((s) => ({ ...s })),
      trace: value.trace.map((entry) => ({ ...entry })),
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

function isPipelineAiAgentsEnabled(override?: boolean): boolean {
  if (override !== undefined) {
    return override;
  }
  const raw = process.env.PIPELINE_AI_AGENTS?.trim().toLowerCase();
  return raw !== "off";
}

function makeCacheKey(maskedText: string, aiAgentsOn: boolean): string {
  const modeTag = aiAgentsOn ? "agents-on" : "agents-off";
  return createHash("sha256")
    .update(`${PROMPT_VERSION}:${modeTag}\0${maskedText}`)
    .digest("hex");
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

  if (confidence < 0.6) {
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

function finalizeExtractedReport(
  baseReport: ExtractedReport,
  maskedText: string,
  source: "ai" | "fallback",
  baseReasons: readonly string[],
  injection: InjectionScanResult,
  prank: PrankScanResult
): {
  report: ExtractedReport;
  place: PlaceRef | null;
  needsVerification: boolean;
  verificationReasons: string[];
  boatRemovedExtractor: boolean;
  locationGuardTrace: TraceEntry | null;
} {
  const locGuarded = guardVagueLocation(baseReport);
  const verification = decideVerification(locGuarded.report, source, baseReasons);
  const merged = applySecurityScanners(
    locGuarded.report,
    verification.needsVerification,
    verification.verificationReasons,
    injection,
    prank
  );
  const extGuard = applyExtractorBoatGuardrail(merged.report, maskedText);
  // Gazetteer lookup ONLY when grounded/guarded location is non-null.
  const matched = extGuard.report.location !== null ? matchPlace(extGuard.report.location) : null;
  const place: PlaceRef | null = matched ? { key: matched.key, name: matched.name } : null;

  return {
    report: extGuard.report,
    place,
    needsVerification: merged.needsVerification,
    verificationReasons: merged.verificationReasons,
    boatRemovedExtractor: extGuard.removed,
    locationGuardTrace: locGuarded.traceEntry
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
  skipReason?: string;
  deduperStats?: {
    pairsChecked: number;
    merged: number;
  };
}

export interface GroundingStat {
  id: string;
  removedFacts: number;
  assertedFacts: number;
}

export interface PipelineOptions {
  circuitBreaker?: CircuitBreaker;
  cache?: TriageCache;
  extractOptions?: Omit<ExtractOptions, "circuitBreaker">;
  pipelineAiAgents?: boolean;
  knownIncidents?: readonly KnownIncident[];
  requestBudgetMs?: number;
  now?: () => number;
}

export interface PipelineOutput {
  results: TriageResult[];
  meta: TriageMeta;
  groundingStats: GroundingStat[];
}

interface PreparedMessage {
  id: string;
  text: string;
  cacheKey: string;
  injection: InjectionScanResult;
  prank: PrankScanResult;
  vulnerableGroups: VulnerableGroup[];
}

export async function runPipeline(
  messages: readonly string[],
  llm: LlmClient | null,
  options: PipelineOptions = {}
): Promise<PipelineOutput> {
  const now = options.now ?? (() => Date.now());
  const requestBudgetMs =
    options.requestBudgetMs ?? options.extractOptions?.requestBudgetMs ?? DEFAULT_REQUEST_BUDGET_MS;
  const deadline = now() + requestBudgetMs;
  const aiAgentsEnabled = isPipelineAiAgentsEnabled(options.pipelineAiAgents);

  const items: PreparedMessage[] = messages.map((message, index) => {
    const sanitized = sanitizeInput(message);
    const masked = maskPII(sanitized);
    return {
      id: `m${index + 1}`,
      text: masked,
      cacheKey: makeCacheKey(masked, aiAgentsEnabled),
      injection: scanInjection(masked),
      prank: scanPrank(masked),
      vulnerableGroups: detectVulnerableGroups(masked)
    };
  });

  const circuitBreaker = options.circuitBreaker ?? new CircuitBreaker();
  const cache = options.cache ?? defaultTriageCache;

  const cachedHits = new Map<string, CachedTriageEntry>();
  const uncachedItems: PreparedMessage[] = [];

  for (const item of items) {
    if (llm !== null) {
      const hit = cache.get(item.cacheKey);
      if (hit !== undefined) {
        cachedHits.set(item.id, hit);
        continue;
      }
    }
    uncachedItems.push(item);
  }

  // Step 1: Extractor
  const extractorBudgetMs = Math.max(1, deadline - now());
  const extractSummary =
    llm !== null && uncachedItems.length > 0
      ? await runExtractor(
          uncachedItems.map((item) => ({ id: item.id, text: item.text })),
          llm,
          {
            ...options.extractOptions,
            requestBudgetMs: extractorBudgetMs,
            now,
            circuitBreaker
          }
        )
      : {
          reports: new Map<string, ExtractedReport>(),
          modelsById: new Map<string, string>(),
          modelsUsed: [] as string[],
          circuitOpen: circuitBreaker.isOpen()
        };

  const prePrioritizer = uncachedItems.map((item) => {
    const aiReport = extractSummary.reports.get(item.id);
    if (aiReport !== undefined) {
      const assertedFacts =
        (aiReport.location !== null ? 1 : 0) +
        (aiReport.peopleCount !== null ? 1 : 0) +
        aiReport.injuries.length +
        aiReport.evidence.length;
      const grounded = groundReport(aiReport, item.text);
      const finalized = finalizeExtractedReport(
        grounded.report,
        item.text,
        "ai",
        grounded.reasons,
        item.injection,
        item.prank
      );
      const modelUsed = extractSummary.modelsById.get(item.id) ?? extractSummary.modelsUsed[0];

      const extractorTrace: TraceEntry = {
        agent: "Extractor",
        version: "v2",
        source: "ai",
        ...(modelUsed ? { model: modelUsed } : {})
      };
      return {
        item,
        source: "ai" as const,
        modelUsed: modelUsed ?? "",
        assertedFacts,
        removedFacts: grounded.removals.total,
        report: finalized.report,
        boatRemovedExtractor: finalized.boatRemovedExtractor,
        locationGuardTrace: finalized.locationGuardTrace,
        place: finalized.place,
        needsVerification: finalized.needsVerification,
        verificationReasons: finalized.verificationReasons,
        extractorTrace
      };
    }

    const fallbackReport = ruleBasedReport(item.id, item.text);
    const finalized = finalizeExtractedReport(
      fallbackReport,
      item.text,
      "fallback",
      [],
      item.injection,
      item.prank
    );
    const extractorTrace: TraceEntry = {
      agent: "Extractor",
      version: "v2",
      source: "rules",
      note: extractSummary.circuitOpen ? "circuit open, rule-based fallback" : "rule-based fallback"
    };
    return {
      item,
      source: "fallback" as const,
      modelUsed: "",
      assertedFacts: 0,
      removedFacts: 0,
      report: finalized.report,
      boatRemovedExtractor: finalized.boatRemovedExtractor,
      locationGuardTrace: finalized.locationGuardTrace,
      place: finalized.place,
      needsVerification: finalized.needsVerification,
      verificationReasons: finalized.verificationReasons,
      extractorTrace
    };
  });

  const canRunFollowUpAi = (): boolean =>
    aiAgentsEnabled &&
    llm !== null &&
    extractSummary.reports.size > 0 &&
    !extractSummary.circuitOpen &&
    deadline - now() >= MIN_REMAINING_FOR_AGENT_AI_MS;

  // Step 2: Prioritizer
  const prioritizerOutputs = await runPrioritizer(
    prePrioritizer.map((entry) => ({
      id: entry.item.id,
      maskedText: entry.item.text,
      report: entry.report,
      vulnerableGroups: entry.item.vulnerableGroups
    })),
    {
      llm,
      useAi: canRunFollowUpAi(),
      timeoutMs: Math.max(1, deadline - now())
    }
  );
  const prioritizerById = new Map(prioritizerOutputs.map((out) => [out.id, out]));

  const postPrioritizer = prePrioritizer.map((entry) => {
    const pOut = prioritizerById.get(entry.item.id)!;
    const updatedReport: ExtractedReport = {
      ...entry.report,
      urgency: pOut.urgency,
      reason: pOut.reason
    };
    return {
      ...entry,
      report: updatedReport,
      priorityScore: pOut.priorityScore,
      responseTarget: pOut.responseTarget,
      prioritizerTrace: pOut.traceEntry
    };
  });

  // Step 3: Deduper (includes sanitized knownIncidents for cross-wave dedup only)
  const newItemIds = new Set(items.map((item) => item.id));
  const preparedKnownInputs: DeduperItemInput[] = (options.knownIncidents ?? [])
    .filter((ki) => !newItemIds.has(ki.id))
    .map((ki) => {
      const sanitized = sanitizeInput(ki.text);
      const masked = maskPII(sanitized);
      const injection = scanInjection(masked);
      const prank = scanPrank(masked);
      const baseReport = ruleBasedReport(ki.id, masked);
      const finalized = finalizeExtractedReport(
        baseReport,
        masked,
        "fallback",
        [],
        injection,
        prank
      );
      return {
        id: ki.id,
        maskedText: masked,
        report: finalized.report,
        place: finalized.place,
        priorityScore: 100,
        vulnerableGroups: detectVulnerableGroups(masked),
        isKnown: true
      };
    });

  const cachedDeduperInputs: DeduperItemInput[] =
    preparedKnownInputs.length > 0
      ? items
          .filter((item) => cachedHits.has(item.id))
          .map((item) => {
            const hit = cachedHits.get(item.id)!;
            return {
              id: item.id,
              maskedText: item.text,
              report: cloneReport(hit.report, item.id),
              place: hit.place ? { ...hit.place } : null,
              priorityScore: hit.priorityScore,
              vulnerableGroups: [...item.vulnerableGroups]
            };
          })
      : [];

  const deduperOutputs = await runDeduper(
    [
      ...postPrioritizer.map((entry) => ({
        id: entry.item.id,
        maskedText: entry.item.text,
        report: entry.report,
        place: entry.place,
        priorityScore: entry.priorityScore,
        vulnerableGroups: entry.item.vulnerableGroups
      })),
      ...cachedDeduperInputs,
      ...preparedKnownInputs
    ],
    {
      llm,
      useAi: canRunFollowUpAi(),
      timeoutMs: Math.max(1, deadline - now())
    }
  );
  const deduperById = new Map(deduperOutputs.map((out) => [out.id, out]));
  const deduperStats = deduperOutputs[0]?.batchStats ?? { pairsChecked: 0, merged: 0 };

  const postDeduper = postPrioritizer.map((entry) => {
    const dOut = deduperById.get(entry.item.id)!;
    // Strip any knownIncident IDs from `duplicates` on new cards cleanly (known items are always primary anyway).
    const knownIdSet = new Set(preparedKnownInputs.map((k) => k.id));
    const filteredDuplicates = dOut.duplicates.filter((id) => !knownIdSet.has(id));
    const updatedReport = dOut.addPossibleDuplicateFlag
      ? {
          ...entry.report,
          flags: addFlag(entry.report.flags, "possible_duplicate")
        }
      : entry.report;
    const needsVerification =
      entry.needsVerification || (dOut.relatedTo.length > 0);
    return {
      ...entry,
      report: updatedReport,
      needsVerification,
      duplicateOf: dOut.duplicateOf,
      duplicates: filteredDuplicates,
      mergeReason: dOut.mergeReason,
      relatedTo: dOut.relatedTo,
      relatedReason: dOut.relatedReason,
      deduperTrace: dOut.traceEntry
    };
  });

  // Step 4: Planner + deterministic post-Planner water guardrail
  const plannerOutputs = await runPlanner(
    postDeduper.map((entry) => ({
      id: entry.item.id,
      maskedText: entry.item.text,
      report: entry.report,
      priorityScore: entry.priorityScore,
      vulnerableGroups: entry.item.vulnerableGroups,
      duplicateOf: entry.duplicateOf
    })),
    {
      llm,
      useAi: canRunFollowUpAi(),
      timeoutMs: Math.max(1, deadline - now())
    }
  );
  const plannerById = new Map(plannerOutputs.map((out) => [out.id, out]));

  const postPlanner = postDeduper.map((entry) => {
    const plOut = plannerById.get(entry.item.id)!;
    const plGuard = applyPlannerBoatGuardrail(plOut.suggestions, entry.item.text);
    const boatRemoved = entry.boatRemovedExtractor || plGuard.removed;
    return {
      ...entry,
      suggestions: plGuard.suggestions,
      plannerTrace: plOut.traceEntry,
      boatRemoved
    };
  });

  // Step 5: Auditor
  const auditorOutputs = await runAuditor(
    postPlanner.map((entry) => ({
      id: entry.item.id,
      maskedText: entry.item.text,
      report: entry.report,
      suggestions: entry.suggestions
    })),
    {
      llm,
      useAi: canRunFollowUpAi(),
      timeoutMs: Math.max(1, deadline - now())
    }
  );
  const auditorById = new Map(auditorOutputs.map((out) => [out.id, out]));

  const uncachedResultsById = new Map<
    string,
    {
      result: TriageResult;
      removedFacts: number;
      assertedFacts: number;
    }
  >();

  const modelsUsed: string[] = [];
  const seenModels = new Set<string>();
  function addModelUsed(modelName: string | undefined): void {
    if (modelName && !seenModels.has(modelName)) {
      seenModels.add(modelName);
      modelsUsed.push(modelName);
    }
  }

  for (const entry of postPlanner) {
    const aOut = auditorById.get(entry.item.id)!;
    const mergedReasons = [...entry.verificationReasons];
    for (const reason of aOut.verificationReasons) {
      if (!mergedReasons.includes(reason)) {
        mergedReasons.push(reason);
      }
    }
    const needsVerification = entry.needsVerification || aOut.needsVerification;
    const trace: TraceEntry[] = [
      entry.extractorTrace,
      ...(entry.locationGuardTrace ? [entry.locationGuardTrace] : []),
      entry.prioritizerTrace,
      entry.deduperTrace,
      entry.plannerTrace,
      ...(entry.boatRemoved ? [{ ...BOAT_GUARDRAIL_TRACE }] : []),
      aOut.traceEntry
    ];

    if (entry.source === "ai") {
      addModelUsed(entry.modelUsed);
    }
    for (const step of trace) {
      addModelUsed(step.model);
    }

    const triageResult: TriageResult = {
      id: entry.item.id,
      originalText: entry.item.text,
      report: entry.report,
      source: entry.source,
      needsVerification,
      verificationReasons: mergedReasons,
      vulnerableGroups: [...entry.item.vulnerableGroups],
      priorityScore: entry.priorityScore,
      responseTarget: entry.responseTarget,
      place: entry.place,
      placeVerified: false,
      duplicateOf: entry.duplicateOf,
      duplicates: entry.duplicates,
      mergeReason: entry.mergeReason,
      ...(entry.relatedTo.length > 0
        ? {
            relatedTo: entry.relatedTo,
            relatedReason: entry.relatedReason
          }
        : {}),
      suggestions: entry.suggestions,
      trace
    };

    if (entry.source === "ai") {
      cache.set(entry.item.cacheKey, {
        report: triageResult.report,
        needsVerification: triageResult.needsVerification,
        verificationReasons: triageResult.verificationReasons,
        priorityScore: triageResult.priorityScore,
        responseTarget: triageResult.responseTarget,
        place: triageResult.place,
        suggestions: triageResult.suggestions,
        trace: triageResult.trace,
        modelUsed: entry.modelUsed,
        groundRemovals: entry.removedFacts,
        assertedFacts: entry.assertedFacts
      });
    }

    uncachedResultsById.set(entry.item.id, {
      result: triageResult,
      removedFacts: entry.removedFacts,
      assertedFacts: entry.assertedFacts
    });
  }

  let aiResults = 0;
  let fallbackResults = 0;
  let cachedCount = 0;
  const groundingStats: GroundingStat[] = [];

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

      const dOut = deduperById.get(item.id);
      const cachedTrace: TraceEntry[] = cachedHit.trace.map((entry) => ({
        ...entry,
        source: "cache" as const
      }));
      if (dOut) {
        const idx = cachedTrace.findIndex((t) => t.agent === "Deduper");
        if (idx !== -1) {
          cachedTrace[idx] = dOut.traceEntry;
        }
      }

      const cachedReport = cloneReport(cachedHit.report, item.id);
      if (dOut?.addPossibleDuplicateFlag) {
        cachedReport.flags = addFlag(cachedReport.flags, "possible_duplicate");
      }

      return {
        id: item.id,
        originalText: item.text,
        report: cachedReport,
        source: "ai",
        needsVerification: cachedHit.needsVerification || (dOut ? dOut.relatedTo.length > 0 : false),
        verificationReasons: [...cachedHit.verificationReasons],
        vulnerableGroups: [...item.vulnerableGroups],
        priorityScore: cachedHit.priorityScore,
        responseTarget: cachedHit.responseTarget,
        place: cachedHit.place ? { ...cachedHit.place } : null,
        placeVerified: false,
        duplicateOf: dOut?.duplicateOf ?? null,
        duplicates: dOut?.duplicates ?? [],
        mergeReason: dOut?.mergeReason ?? null,
        ...(dOut && dOut.relatedTo.length > 0
          ? {
              relatedTo: dOut.relatedTo,
              relatedReason: dOut.relatedReason
            }
          : {}),
        suggestions: cachedHit.suggestions.map((s) => ({ ...s })),
        trace: cachedTrace
      };
    }

    const built = uncachedResultsById.get(item.id)!;
    if (built.result.source === "ai") {
      aiResults += 1;
    } else {
      fallbackResults += 1;
    }
    groundingStats.push({
      id: item.id,
      removedFacts: built.removedFacts,
      assertedFacts: built.assertedFacts
    });
    return built.result;
  });

  const mode: TriageMeta["mode"] =
    aiResults === results.length && results.length > 0
      ? "ai"
      : aiResults > 0
        ? "partial"
        : "backup";

  const skipReason = "skipReason" in extractSummary ? extractSummary.skipReason : undefined;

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
      circuitOpen: extractSummary.circuitOpen,
      ...(skipReason ? { skipReason } : {}),
      deduperStats
    },
    groundingStats
  };
}
