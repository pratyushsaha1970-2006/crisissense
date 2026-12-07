import { CircuitBreaker } from "../triage/circuitBreaker.js";
import { geminiExtractorSchema } from "../triage/geminiSchema.js";
import {
  isBreakerFailureError,
  isRateLimitFailFastError,
  type LlmClient
} from "../triage/llm.js";
import { buildUserContent, loadPrompt, type PromptMessageItem } from "../triage/promptBuilder.js";
import { type ExtractedReport, ExtractorResponseSchema } from "../triage/schema.js";

export const name = "extractor";
export const version = 2;

const BATCH_SIZE = 4;
const MAX_CONCURRENCY = 3;
const STAGGER_MS = 1_000;
const SPLIT_MIN_BUDGET_MS = 10_000;
const REQUEST_BUDGET_MS = 55_000;
const MAX_PARSE_ATTEMPTS = 2;

export interface ExtractOptions {
  circuitBreaker?: CircuitBreaker;
  requestBudgetMs?: number;
  batchDelayMs?: number;
  staggerMs?: number;
  concurrency?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ExtractSummary {
  reports: Map<string, ExtractedReport>;
  modelsById: Map<string, string>;
  modelsUsed: string[];
  circuitOpen: boolean;
  skipReason?: string;
}

type BatchAttemptOutcome =
  | { ok: true; reports: Map<string, ExtractedReport>; modelUsed: string }
  | { ok: false; breakerFailure: boolean; rateLimited: boolean; busyModelCount: number };

function formatSafeError(err: unknown): string {
  const errName = err instanceof Error ? err.name : typeof err;
  const status =
    typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
      ? err.status
      : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const apiKey = process.env.GEMINI_API_KEY;
  const redacted =
    apiKey && apiKey.length > 0 ? rawMessage.split(apiKey).join("[REDACTED]") : rawMessage;
  const message = redacted.replace(/\s+/g, " ").trim().slice(0, 200);

  if (
    errName === "TimeoutError" ||
    errName === "AbortError" ||
    message.toLowerCase().includes("timeout")
  ) {
    return "timeout";
  }
  if (status !== undefined) {
    return `status=${status} ${message}`.trim();
  }
  return `${errName} ${message}`.trim();
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function extractBatch(
  batch: readonly PromptMessageItem[],
  batchLabel: string,
  system: string,
  llm: LlmClient,
  signal: AbortSignal,
  timeoutMs: number
): Promise<BatchAttemptOutcome> {
  const user = buildUserContent(batch);
  const validIds = new Set(batch.map((item) => item.id));

  for (let attempt = 1; attempt <= MAX_PARSE_ATTEMPTS; attempt++) {
    if (signal.aborted) {
      return { ok: false, breakerFailure: false, rateLimited: false, busyModelCount: 0 };
    }

    let rawText: string;
    let modelUsed: string;

    try {
      const response = await llm.generateJson({
        system,
        user,
        jsonSchema: geminiExtractorSchema,
        timeoutMs,
        signal
      });
      rawText = response.text;
      modelUsed = response.modelUsed;
    } catch (err) {
      console.warn(
        `[extractor] batch=${batchLabel} attempt=${attempt} failed: ${formatSafeError(err)}`
      );
      const busyCount =
        typeof err === "object" &&
        err !== null &&
        "busyModelCount" in err &&
        typeof (err as { busyModelCount?: unknown }).busyModelCount === "number"
          ? ((err as { busyModelCount: number }).busyModelCount)
          : 2;
      return {
        ok: false,
        breakerFailure: isBreakerFailureError(err),
        rateLimited: isRateLimitFailFastError(err),
        busyModelCount: busyCount
      };
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      const validated = ExtractorResponseSchema.safeParse(parsed);
      if (!validated.success) {
        const issues = validated.error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ")
          .replace(/\s+/g, " ")
          .slice(0, 240);
        console.warn(
          `[extractor] model=${modelUsed} batch=${batchLabel} attempt=${attempt} failed: ZodError ${issues}`
        );
        continue;
      }

      const byId = new Map<string, ExtractedReport>();
      for (const report of validated.data.reports) {
        if (validIds.has(report.id) && !byId.has(report.id)) {
          byId.set(report.id, report);
        }
      }
      return { ok: true, reports: byId, modelUsed };
    } catch (err) {
      console.warn(
        `[extractor] model=${modelUsed} batch=${batchLabel} attempt=${attempt} failed: ${formatSafeError(err)}`
      );
    }
  }

  return { ok: false, breakerFailure: false, rateLimited: false, busyModelCount: 0 };
}

function formatCircuitOpenSkipReason(breaker: CircuitBreaker): string {
  const failures =
    typeof breaker.getFailureCount === "function" ? breaker.getFailureCount() : 3;
  const retryIn =
    typeof breaker.getRetryAfterSeconds === "function" ? breaker.getRetryAfterSeconds() : 30;
  return `circuit open (${failures} failed requests, retry in ${retryIn} s)`;
}

export async function extract(
  items: readonly PromptMessageItem[],
  llm: LlmClient,
  options: ExtractOptions = {}
): Promise<ExtractSummary> {
  const reports = new Map<string, ExtractedReport>();
  const modelsById = new Map<string, string>();
  const modelsUsed: string[] = [];
  const seenModels = new Set<string>();
  const circuitBreaker = options.circuitBreaker ?? new CircuitBreaker();

  if (items.length === 0) {
    return {
      reports,
      modelsById,
      modelsUsed,
      circuitOpen: circuitBreaker.isOpen()
    };
  }

  if (circuitBreaker.isOpen()) {
    const skipReason = formatCircuitOpenSkipReason(circuitBreaker);
    console.warn(`[extractor] AI skipped: ${skipReason}`);
    return {
      reports,
      modelsById,
      modelsUsed,
      circuitOpen: true,
      skipReason
    };
  }

  const now = options.now ?? (() => Date.now());
  const startTime = now();
  const requestBudgetMs = options.requestBudgetMs ?? REQUEST_BUDGET_MS;
  const deadline = startTime + requestBudgetMs;
  const budgetController = new AbortController();

  const waitFn = options.sleep
    ? (ms: number) => options.sleep!(ms)
    : (ms: number) => defaultSleep(ms, budgetController.signal);

  const batchDelayMs = options.batchDelayMs ?? 0;
  const staggerMs = options.staggerMs ?? (batchDelayMs > 0 ? 0 : STAGGER_MS);
  const concurrency = Math.max(1, options.concurrency ?? MAX_CONCURRENCY);

  const budgetExpiredPromise = new Promise<BatchAttemptOutcome>((resolve) => {
    const timer = setTimeout(() => {
      budgetController.abort(new Error(`Triage request budget (${requestBudgetMs}ms) exceeded`));
      resolve({ ok: false, breakerFailure: true, rateLimited: false, busyModelCount: 0 });
    }, requestBudgetMs);

    budgetController.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });

  const system = loadPrompt(name, version);
  const batches: PromptMessageItem[][] = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    batches.push(items.slice(i, i + BATCH_SIZE));
  }

  let requestHadSuccess = false;
  let requestHadBreakerFailure = false;
  let requestHadRateLimit = false;
  let rateLimitBusyCount = 2;
  let alreadyRecordedFailure = false;

  function recordOutcome(outcome: { reports: Map<string, ExtractedReport>; modelUsed: string }): void {
    if (!seenModels.has(outcome.modelUsed)) {
      seenModels.add(outcome.modelUsed);
      modelsUsed.push(outcome.modelUsed);
    }
    for (const [id, report] of outcome.reports) {
      reports.set(id, report);
      modelsById.set(id, outcome.modelUsed);
    }
  }

  async function runSingleBatch(index: number, isHalfOpenTrial = false): Promise<void> {
    if (index > 0) {
      if (batchDelayMs > 0) {
        const waitMs = Math.min(batchDelayMs, Math.max(0, deadline - now()));
        if (waitMs > 0) {
          await waitFn(waitMs);
        }
      } else if (staggerMs > 0) {
        const targetStart = startTime + index * staggerMs;
        const waitMs = targetStart - now();
        if (waitMs > 0) {
          await waitFn(waitMs);
        }
      }
    }

    const remainingMs = deadline - now();
    if (remainingMs <= 0 || budgetController.signal.aborted || circuitBreaker.isOpen()) {
      return;
    }

    const batch = batches[index]!;
    const outcome = await Promise.race([
      extractBatch(batch, String(index + 1), system, llm, budgetController.signal, remainingMs),
      budgetExpiredPromise
    ]);

    if (outcome.ok) {
      requestHadSuccess = true;
      recordOutcome(outcome);
      if (isHalfOpenTrial) {
        circuitBreaker.recordSuccess();
      }
      return;
    }

    let batchBreakerFailure = outcome.breakerFailure;
    let batchRateLimited = outcome.rateLimited;
    if (outcome.rateLimited) {
      rateLimitBusyCount = outcome.busyModelCount;
    }

    // Split-on-failure: if a multi-item batch failed on every model and >= 10 s remain, retry 1-by-1 sequentially.
    const remainingAfterBatch = deadline - now();
    if (
      batch.length > 1 &&
      remainingAfterBatch >= SPLIT_MIN_BUDGET_MS &&
      !budgetController.signal.aborted &&
      !circuitBreaker.isOpen()
    ) {
      let anySingleSucceeded = false;
      for (let j = 0; j < batch.length; j++) {
        const singleRemaining = deadline - now();
        if (singleRemaining <= 0 || budgetController.signal.aborted || circuitBreaker.isOpen()) {
          break;
        }

        const singleItem = batch[j]!;
        const singleOutcome = await Promise.race([
          extractBatch(
            [singleItem],
            `${index + 1}.${j + 1}`,
            system,
            llm,
            budgetController.signal,
            singleRemaining
          ),
          budgetExpiredPromise
        ]);

        if (singleOutcome.ok) {
          anySingleSucceeded = true;
          requestHadSuccess = true;
          recordOutcome(singleOutcome);
        } else {
          if (singleOutcome.breakerFailure) {
            batchBreakerFailure = true;
          }
          if (singleOutcome.rateLimited) {
            batchRateLimited = true;
            rateLimitBusyCount = singleOutcome.busyModelCount;
          }
        }
      }

      if (anySingleSucceeded) {
        if (isHalfOpenTrial) {
          circuitBreaker.recordSuccess();
        }
        return;
      }
    }

    if (batchBreakerFailure) {
      requestHadBreakerFailure = true;
      if (isHalfOpenTrial && !alreadyRecordedFailure) {
        circuitBreaker.recordFailure();
        alreadyRecordedFailure = true;
      }
    } else if (batchRateLimited) {
      requestHadRateLimit = true;
    }
  }

  let nextBatchIndex = 0;
  let halfOpenRateLimitAborted = false;

  async function runWorker(): Promise<void> {
    while (true) {
      const index = nextBatchIndex;
      if (index >= batches.length) {
        return;
      }
      nextBatchIndex += 1;
      await runSingleBatch(index);
    }
  }

  try {
    if (circuitBreaker.getState() === "half-open" && batches.length > 0) {
      nextBatchIndex = 1;
      await runSingleBatch(0, true);
      if (!requestHadSuccess && requestHadRateLimit && !requestHadBreakerFailure) {
        halfOpenRateLimitAborted = true;
      }
    }

    if (!circuitBreaker.isOpen() && !halfOpenRateLimitAborted && nextBatchIndex < batches.length) {
      const remainingBatches = batches.length - nextBatchIndex;
      const workerCount = Math.min(concurrency, remainingBatches);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }
  } finally {
    budgetController.abort();
  }

  // Record at most ONE failure (or success) per request on the circuit breaker.
  if (requestHadSuccess) {
    circuitBreaker.recordSuccess();
  } else if (requestHadBreakerFailure && !alreadyRecordedFailure) {
    circuitBreaker.recordFailure();
  }

  let skipReason: string | undefined;
  const openNow = circuitBreaker.isOpen();
  if (openNow) {
    skipReason = formatCircuitOpenSkipReason(circuitBreaker);
    console.warn(`[extractor] AI skipped: ${skipReason}`);
  } else if (reports.size === 0 && requestHadRateLimit) {
    const busyLabel = rateLimitBusyCount === 2 ? "both models busy" : "all models busy";
    skipReason = `rate limited (${busyLabel})`;
    console.warn(`[extractor] AI skipped: ${skipReason}`);
  }

  return {
    reports,
    modelsById,
    modelsUsed,
    circuitOpen: openNow,
    ...(skipReason ? { skipReason } : {})
  };
}

export async function run(
  items: readonly PromptMessageItem[],
  llm: LlmClient,
  options: ExtractOptions = {}
): Promise<ExtractSummary> {
  return extract(items, llm, options);
}
