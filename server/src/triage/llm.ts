import { GoogleGenAI, ThinkingLevel, type GenerateContentConfig } from "@google/genai";

export interface LlmGenerateJsonArgs {
  system: string;
  user: string;
  jsonSchema: object;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface LlmGenerateJsonResult {
  text: string;
  modelUsed: string;
}

export interface LlmClient {
  generateJson(args: LlmGenerateJsonArgs): Promise<LlmGenerateJsonResult>;
}

export interface GeminiEnvInput {
  GEMINI_MODELS?: string;
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
}

export interface GeminiClientOptions {
  thinking?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  retry503DelayMs?: number;
  jitterMs?: () => number;
  generateContent?: (params: {
    model: string;
    contents: string;
    config: GenerateContentConfig;
  }) => Promise<{ text?: string }>;
}

type ModelThinkingPref = { mode: "level"; level: ThinkingLevel } | { mode: "none" };

const MAX_ATTEMPT_TIMEOUT_MS = 20_000;
const COOLDOWN_429_MS = 60_000;
const COOLDOWN_503_OR_TIMEOUT_MS = 20_000;
const FIRST_MODEL_503_RETRY_DELAY_MS = 1_500;
const FIRST_MODEL_503_MIN_BUDGET_MS = 25_000;
const COOLDOWN_WAIT_RESERVE_MS = 8_000;
const DEFAULT_MAX_JITTER_MS = 250;

// Remember working thinking settings per model across the process lifetime.
const processThinkingPrefs = new Map<string, ModelThinkingPref>();

export function clearModelThinkingCache(): void {
  processThinkingPrefs.clear();
}

export function parseModelChain(env: GeminiEnvInput): string[] {
  const fromList = (env.GEMINI_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  const candidates =
    fromList.length > 0
      ? fromList
      : [env.GEMINI_MODEL, env.GEMINI_FALLBACK_MODEL]
          .map((m) => m?.trim() ?? "")
          .filter((m) => m.length > 0);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const model of candidates) {
    if (!seen.has(model)) {
      seen.add(model);
      unique.push(model);
    }
  }
  return unique;
}

function resolveThinkingLevel(raw?: string): ThinkingLevel {
  const normalized = (raw ?? "minimal").trim().toUpperCase();
  switch (normalized) {
    case "MINIMAL":
      return ThinkingLevel.MINIMAL;
    case "LOW":
      return ThinkingLevel.LOW;
    case "MEDIUM":
      return ThinkingLevel.MEDIUM;
    case "HIGH":
      return ThinkingLevel.HIGH;
    case "XHIGH":
      return ThinkingLevel.XHIGH;
    default:
      return ThinkingLevel.MINIMAL;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultJitter(): number {
  return Math.floor(Math.random() * DEFAULT_MAX_JITTER_MS);
}

function getHttpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
    return err.status;
  }
  return undefined;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function redactErrorMessage(err: unknown, apiKey: string): string {
  const raw = getErrorMessage(err);
  const redacted = apiKey.length > 0 ? raw.split(apiKey).join("[REDACTED]") : raw;
  return redacted.replace(/\s+/g, " ").trim().slice(0, 200);
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return true;
  }
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes("timed out") || msg.includes("timeout");
}

function isRateLimitError(err: unknown): boolean {
  if (getHttpStatus(err) === 429) {
    return true;
  }
  return getErrorMessage(err).toUpperCase().includes("RESOURCE_EXHAUSTED");
}

export function isRateLimitFailFastError(err: unknown): boolean {
  if (isRateLimitError(err)) {
    return true;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    "isRateLimitFailFast" in err &&
    (err as { isRateLimitFailFast?: unknown }).isRateLimitFailFast === true
  );
}

export function isBreakerFailureError(err: unknown): boolean {
  if (isRateLimitFailFastError(err)) {
    return false;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "isAttemptTimeout" in err &&
    (err as { isAttemptTimeout?: unknown }).isAttemptTimeout === true
  ) {
    return true;
  }
  if (isTimeoutError(err)) {
    return true;
  }
  const status = getHttpStatus(err);
  if (status !== undefined) {
    return status >= 500;
  }
  return true;
}

function isUnavailableError(err: unknown): boolean {
  if (getHttpStatus(err) === 503) {
    return true;
  }
  return getErrorMessage(err).toUpperCase().includes("UNAVAILABLE");
}

function isSchemaRejectionError(err: unknown): boolean {
  return getHttpStatus(err) === 400 && getErrorMessage(err).toLowerCase().includes("schema");
}

function isThinkingRejectionError(err: unknown): boolean {
  return getHttpStatus(err) === 400 && getErrorMessage(err).toLowerCase().includes("thinking");
}

function formatAttemptReason(err: unknown, timedOut: boolean, apiKey: string): string {
  if (timedOut || isTimeoutError(err)) {
    return "timeout";
  }
  const status = getHttpStatus(err);
  const name = err instanceof Error ? err.name : typeof err;
  const msg = redactErrorMessage(err, apiKey);
  if (status !== undefined) {
    return `status=${status} ${msg}`.trim();
  }
  return `${name} ${msg}`.trim();
}

export function createGeminiClient(
  apiKey: string,
  modelsInput: readonly string[] | string,
  options: GeminiClientOptions = {}
): LlmClient {
  const models = (
    typeof modelsInput === "string"
      ? [modelsInput.trim()]
      : modelsInput.map((m) => m.trim())
  ).filter((m) => m.length > 0);

  if (models.length === 0) {
    throw new Error("createGeminiClient requires at least one model");
  }

  const ai = options.generateContent ? null : new GoogleGenAI({ apiKey });
  const generateContent =
    options.generateContent ??
    ((params: { model: string; contents: string; config: GenerateContentConfig }) =>
      ai!.models.generateContent(params));

  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const retry503DelayMs = options.retry503DelayMs ?? FIRST_MODEL_503_RETRY_DELAY_MS;
  const jitterMs = options.jitterMs ?? defaultJitter;
  const defaultThinkingLevel = resolveThinkingLevel(
    options.thinking ?? process.env.GEMINI_THINKING
  );
  const modelCooldowns = new Map<string, number>();
  const modelCooldownReasons = new Map<string, "rate_limit" | "unavailable">();

  async function invokeSingleAttempt(
    targetModel: string,
    args: LlmGenerateJsonArgs,
    attemptTimeoutMs: number,
    includeSchema: boolean,
    thinkingPref: ModelThinkingPref
  ): Promise<{ text: string }> {
    const attemptController = new AbortController();
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const onOuterAbort = () => {
      attemptController.abort(args.signal?.reason ?? new Error("Request budget exceeded"));
    };

    if (args.signal) {
      if (args.signal.aborted) {
        throw args.signal.reason instanceof Error
          ? args.signal.reason
          : new Error("Request budget exceeded");
      }
      args.signal.addEventListener("abort", onOuterAbort, { once: true });
    }

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        const timeoutError = new Error(`Gemini request timed out after ${attemptTimeoutMs}ms`);
        attemptController.abort(timeoutError);
        reject(timeoutError);
      }, attemptTimeoutMs);
    });

    const config: GenerateContentConfig = {
      systemInstruction: args.system,
      responseMimeType: "application/json",
      temperature: 0,
      abortSignal: attemptController.signal
    };
    if (includeSchema) {
      config.responseJsonSchema = args.jsonSchema;
    }
    if (thinkingPref.mode === "level") {
      config.thinkingConfig = { thinkingLevel: thinkingPref.level };
    }

    try {
      const response = await Promise.race([
        generateContent({
          model: targetModel,
          contents: args.user,
          config
        }),
        timeoutPromise
      ]);

      if (!response.text) {
        throw new Error("Gemini returned an empty response");
      }
      return { text: response.text };
    } catch (err) {
      if (timedOut) {
        const timeoutErr = err instanceof Error ? err : new Error("timeout");
        Object.assign(timeoutErr, { isAttemptTimeout: true });
        throw timeoutErr;
      }
      throw err;
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (args.signal) {
        args.signal.removeEventListener("abort", onOuterAbort);
      }
    }
  }

  async function tryModel(
    targetModel: string,
    isFirstModelInChain: boolean,
    args: LlmGenerateJsonArgs,
    callDeadline: number,
    modelsLeftToTry: number
  ): Promise<string> {
    let includeSchema = true;
    let schemaRetried = false;
    let thinkingPref: ModelThinkingPref =
      processThinkingPrefs.get(targetModel) ?? { mode: "level", level: defaultThinkingLevel };
    let firstModel503Retried = false;
    let attemptNumber = 0;

    while (true) {
      if (args.signal?.aborted) {
        throw args.signal.reason instanceof Error
          ? args.signal.reason
          : new Error("Request budget exceeded");
      }

      const remainingBudget = callDeadline - now();
      if (remainingBudget <= 0) {
        const budgetErr = new Error("Request budget exceeded");
        Object.assign(budgetErr, { isAttemptTimeout: true });
        throw budgetErr;
      }

      const attemptTimeoutMs = Math.max(
        1,
        Math.min(MAX_ATTEMPT_TIMEOUT_MS, Math.floor(remainingBudget / modelsLeftToTry))
      );

      attemptNumber += 1;

      try {
        const result = await invokeSingleAttempt(
          targetModel,
          args,
          attemptTimeoutMs,
          includeSchema,
          thinkingPref
        );
        // Remember the working thinking setting for this model for process lifetime.
        processThinkingPrefs.set(targetModel, thinkingPref);
        return result.text;
      } catch (err) {
        if (args.signal?.aborted) {
          throw err;
        }

        const timedOut =
          (typeof err === "object" &&
            err !== null &&
            "isAttemptTimeout" in err &&
            err.isAttemptTimeout === true) ||
          isTimeoutError(err);

        const reason = formatAttemptReason(err, timedOut, apiKey);
        console.warn(`[llm] model=${targetModel} attempt=${attemptNumber} failed: ${reason}`);

        if (!timedOut && includeSchema && !schemaRetried && isSchemaRejectionError(err)) {
          console.warn("[llm] schema rejected, retrying in JSON-only mode");
          includeSchema = false;
          schemaRetried = true;
          continue;
        }

        if (!timedOut && thinkingPref.mode === "level" && isThinkingRejectionError(err)) {
          if (thinkingPref.level !== ThinkingLevel.LOW) {
            console.warn(
              `[llm] model=${targetModel} thinking rejected, retrying with level LOW`
            );
            thinkingPref = { mode: "level", level: ThinkingLevel.LOW };
            processThinkingPrefs.set(targetModel, thinkingPref);
            continue;
          }

          console.warn(
            `[llm] model=${targetModel} thinking rejected, retrying without thinkingConfig`
          );
          thinkingPref = { mode: "none" };
          processThinkingPrefs.set(targetModel, thinkingPref);
          continue;
        }

        const remainingAfterFailure = callDeadline - now();
        if (
          !timedOut &&
          isFirstModelInChain &&
          !firstModel503Retried &&
          isUnavailableError(err) &&
          remainingAfterFailure > FIRST_MODEL_503_MIN_BUDGET_MS
        ) {
          firstModel503Retried = true;
          const waitMs = retry503DelayMs + jitterMs();
          await sleep(waitMs);
          continue;
        }

        if (isRateLimitError(err)) {
          modelCooldowns.set(targetModel, now() + COOLDOWN_429_MS);
          modelCooldownReasons.set(targetModel, "rate_limit");
        } else if (timedOut || isUnavailableError(err)) {
          modelCooldowns.set(targetModel, now() + COOLDOWN_503_OR_TIMEOUT_MS);
          modelCooldownReasons.set(targetModel, "unavailable");
        }

        throw err;
      }
    }
  }

  return {
    async generateJson(args: LlmGenerateJsonArgs): Promise<LlmGenerateJsonResult> {
      const startTime = now();
      const callDeadline = startTime + args.timeoutMs;
      let eligibleModels = models.filter((m) => (modelCooldowns.get(m) ?? 0) <= startTime);

      if (eligibleModels.length === 0) {
        const earliestUntil = Math.min(
          ...models.map((m) => modelCooldowns.get(m) ?? Number.POSITIVE_INFINITY)
        );
        const waitMs = Math.max(0, earliestUntil - startTime);
        const remainingBudget = callDeadline - startTime;

        if (waitMs < remainingBudget - COOLDOWN_WAIT_RESERVE_MS && !args.signal?.aborted) {
          await sleep(waitMs);
          if (args.signal?.aborted) {
            throw args.signal.reason instanceof Error
              ? args.signal.reason
              : new Error("Request budget exceeded");
          }
          const afterWait = now();
          eligibleModels = models.filter((m) => (modelCooldowns.get(m) ?? 0) <= afterWait);
        }

        if (eligibleModels.length === 0) {
          const allRateLimited = models.every((m) => modelCooldownReasons.get(m) === "rate_limit");
          const cooldownErr = new Error("All Gemini models are in cooldown");
          Object.assign(cooldownErr, {
            isRateLimitFailFast: true,
            allRateLimited,
            busyModelCount: models.length
          });
          throw cooldownErr;
        }
      }

      let lastError: unknown;
      const attemptErrors: unknown[] = [];

      for (let i = 0; i < eligibleModels.length; i++) {
        if (args.signal?.aborted) {
          throw args.signal.reason instanceof Error
            ? args.signal.reason
            : new Error("Request budget exceeded");
        }

        const targetModel = eligibleModels[i]!;
        const isFirstModelInChain = targetModel === models[0];
        const modelsLeftToTry = eligibleModels.length - i;

        try {
          const text = await tryModel(
            targetModel,
            isFirstModelInChain,
            args,
            callDeadline,
            modelsLeftToTry
          );
          return { text, modelUsed: targetModel };
        } catch (err) {
          lastError = err;
          attemptErrors.push(err);
        }
      }

      const finalError = lastError instanceof Error ? lastError : new Error("All Gemini models failed");
      if (attemptErrors.length > 0 && attemptErrors.every((e) => isRateLimitFailFastError(e))) {
        Object.assign(finalError, {
          isRateLimitFailFast: true,
          busyModelCount: models.length
        });
      }
      throw finalError;
    }
  };
}
