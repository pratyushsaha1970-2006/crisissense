import { GoogleGenAI, type GenerateContentConfig } from "@google/genai";

export interface LlmGenerateJsonArgs {
  system: string;
  user: string;
  jsonSchema: object;
  timeoutMs: number;
}

export interface LlmClient {
  generateJson(args: LlmGenerateJsonArgs): Promise<string>;
}

export interface GeminiClientOptions {
  fallbackModel?: string;
  sleep?: (ms: number) => Promise<void>;
  baseBackoffMs?: number;
  generateContent?: (params: {
    model: string;
    contents: string;
    config: GenerateContentConfig;
  }) => Promise<{ text?: string }>;
}

const TRANSIENT_STATUSES = new Set([429, 503]);
const MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 500;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function isSchemaRejectionError(err: unknown): boolean {
  return getHttpStatus(err) === 400 && getErrorMessage(err).toLowerCase().includes("schema");
}

function isTransientError(err: unknown): boolean {
  const status = getHttpStatus(err);
  return status !== undefined && TRANSIENT_STATUSES.has(status);
}

export function createGeminiClient(
  apiKey: string,
  model: string,
  options: GeminiClientOptions = {}
): LlmClient {
  const ai = options.generateContent ? null : new GoogleGenAI({ apiKey });
  const generateContent =
    options.generateContent ??
    ((params: { model: string; contents: string; config: GenerateContentConfig }) =>
      ai!.models.generateContent(params));

  const sleep = options.sleep ?? defaultSleep;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const fallbackModel = options.fallbackModel?.trim() || undefined;

  async function callModelWithSafetyNet(
    targetModel: string,
    args: LlmGenerateJsonArgs,
    signal: AbortSignal
  ): Promise<string> {
    let includeSchema = true;
    let schemaRetried = false;

    for (let transientAttempt = 0; transientAttempt <= MAX_TRANSIENT_RETRIES; transientAttempt++) {
      if (signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Request aborted");
      }

      const config: GenerateContentConfig = {
        systemInstruction: args.system,
        responseMimeType: "application/json",
        temperature: 0,
        abortSignal: signal
      };
      if (includeSchema) {
        config.responseJsonSchema = args.jsonSchema;
      }

      try {
        const response = await generateContent({
          model: targetModel,
          contents: args.user,
          config
        });
        if (!response.text) {
          throw new Error("Gemini returned an empty response");
        }
        return response.text;
      } catch (err) {
        if (signal.aborted) {
          throw err;
        }

        if (includeSchema && !schemaRetried && isSchemaRejectionError(err)) {
          console.warn("[llm] schema rejected, retrying in JSON-only mode");
          includeSchema = false;
          schemaRetried = true;
          transientAttempt--;
          continue;
        }

        if (isTransientError(err) && transientAttempt < MAX_TRANSIENT_RETRIES) {
          const delayMs = baseBackoffMs * 2 ** transientAttempt;
          await sleep(delayMs);
          continue;
        }

        throw err;
      }
    }

    throw new Error("Gemini request failed after retries");
  }

  return {
    async generateJson(args: LlmGenerateJsonArgs): Promise<string> {
      const controller = new AbortController();
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          const timeoutError = new Error(`Gemini request timed out after ${args.timeoutMs}ms`);
          controller.abort(timeoutError);
          reject(timeoutError);
        }, args.timeoutMs);
      });

      const workPromise = (async () => {
        try {
          return await callModelWithSafetyNet(model, args, controller.signal);
        } catch (err) {
          if (
            fallbackModel &&
            fallbackModel !== model &&
            !controller.signal.aborted
          ) {
            return await callModelWithSafetyNet(fallbackModel, args, controller.signal);
          }
          throw err;
        }
      })();

      try {
        return await Promise.race([workPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    }
  };
}
