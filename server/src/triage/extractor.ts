import { CircuitBreaker } from "./circuitBreaker.js";
import { geminiExtractorSchema } from "./geminiSchema.js";
import type { LlmClient } from "./llm.js";
import { buildUserContent, loadPrompt, type PromptMessageItem } from "./promptBuilder.js";
import { type ExtractedReport, ExtractorResponseSchema } from "./schema.js";

const BATCH_SIZE = 4;
const MAX_CONCURRENCY = 3;
const REQUEST_BUDGET_MS = 55_000;
const MAX_PARSE_ATTEMPTS = 2;

export interface ExtractOptions {
  circuitBreaker?: CircuitBreaker;
  requestBudgetMs?: number;
  batchDelayMs?: number;
  concurrency?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ExtractSummary {
  reports: Map<string, ExtractedReport>;
  modelsById: Map<string, string>;
  modelsUsed: string[];
  circuitOpen: boolean;
}

function formatSafeError(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const status =
    typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
      ? err.status
      : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const apiKey = process.env.GEMINI_API_KEY;
  const redacted =
    apiKey && apiKey.length > 0 ? rawMessage.split(apiKey).join("[REDACTED]") : rawMessage;
  const message = redacted.replace(/\s+/g, " ").trim().slice(0, 200);

  if (name === "TimeoutError" || name === "AbortError" || message.toLowerCase().includes("timeout")) {
    return "timeout";
  }
  if (status !== undefined) {
    return `status=${status} ${message}`.trim();
  }
  return `${name} ${message}`.trim();
}

async function extractBatch(
  batch: readonly PromptMessageItem[],
  batchIndex: number,
  system: string,
  llm: LlmClient,
  signal: AbortSignal,
  timeoutMs: number
): Promise<{ reports: Map<string, ExtractedReport>; modelUsed: string } | null> {
  const user = buildUserContent(batch);
  const validIds = new Set(batch.map((item) => item.id));

  for (let attempt = 1; attempt <= MAX_PARSE_ATTEMPTS; attempt++) {
    if (signal.aborted) {
      return null;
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
        `[extractor] batch=${batchIndex + 1} attempt=${attempt} failed: ${formatSafeError(err)}`
      );
      return null;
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
          `[extractor] model=${modelUsed} batch=${batchIndex + 1} attempt=${attempt} failed: ZodError ${issues}`
        );
        continue;
      }

      const byId = new Map<string, ExtractedReport>();
      for (const report of validated.data.reports) {
        if (validIds.has(report.id) && !byId.has(report.id)) {
          byId.set(report.id, report);
        }
      }
      return { reports: byId, modelUsed };
    } catch (err) {
      console.warn(
        `[extractor] model=${modelUsed} batch=${batchIndex + 1} attempt=${attempt} failed: ${formatSafeError(err)}`
      );
    }
  }

  return null;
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

  if (items.length === 0 || circuitBreaker.isOpen()) {
    return {
      reports,
      modelsById,
      modelsUsed,
      circuitOpen: circuitBreaker.isOpen()
    };
  }

  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const batchDelayMs = options.batchDelayMs ?? 0;
  const concurrency = Math.max(1, options.concurrency ?? MAX_CONCURRENCY);
  const requestBudgetMs = options.requestBudgetMs ?? REQUEST_BUDGET_MS;
  const deadline = now() + requestBudgetMs;
  const budgetController = new AbortController();

  const budgetExpiredPromise = new Promise<null>((resolve) => {
    const timer = setTimeout(() => {
      budgetController.abort(new Error(`Triage request budget (${requestBudgetMs}ms) exceeded`));
      resolve(null);
    }, requestBudgetMs);

    budgetController.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });

  const system = loadPrompt("extractor", 1);
  const batches: PromptMessageItem[][] = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    batches.push(items.slice(i, i + BATCH_SIZE));
  }

  async function runSingleBatch(index: number): Promise<void> {
    const remainingMs = deadline - now();
    if (remainingMs <= 0 || budgetController.signal.aborted || circuitBreaker.isOpen()) {
      return;
    }

    const batch = batches[index]!;
    if (index > 0 && batchDelayMs > 0) {
      const waitMs = Math.min(batchDelayMs, Math.max(0, deadline - now()));
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      if (now() >= deadline || budgetController.signal.aborted || circuitBreaker.isOpen()) {
        return;
      }
    }

    const timeoutMs = remainingMs;
    const outcome = await Promise.race([
      extractBatch(batch, index, system, llm, budgetController.signal, timeoutMs),
      budgetExpiredPromise
    ]);

    if (outcome !== null) {
      circuitBreaker.recordSuccess();
      if (!seenModels.has(outcome.modelUsed)) {
        seenModels.add(outcome.modelUsed);
        modelsUsed.push(outcome.modelUsed);
      }
      for (const [id, report] of outcome.reports) {
        reports.set(id, report);
        modelsById.set(id, outcome.modelUsed);
      }
    } else {
      circuitBreaker.recordFailure();
    }
  }

  let nextBatchIndex = 0;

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
      await runSingleBatch(0);
    }

    if (!circuitBreaker.isOpen() && nextBatchIndex < batches.length) {
      const remainingBatches = batches.length - nextBatchIndex;
      const workerCount = Math.min(concurrency, remainingBatches);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }
  } finally {
    budgetController.abort();
  }

  return {
    reports,
    modelsById,
    modelsUsed,
    circuitOpen: circuitBreaker.isOpen()
  };
}
