import { geminiExtractorSchema } from "./geminiSchema.js";
import type { LlmClient } from "./llm.js";
import { buildUserContent, loadPrompt, type PromptMessageItem } from "./promptBuilder.js";
import { type ExtractedReport, ExtractorResponseSchema } from "./schema.js";

const BATCH_SIZE = 10;
const EXTRACT_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 2;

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
  const message = redacted.replace(/\s+/g, " ").trim().slice(0, 300);

  const parts = [name];
  if (status !== undefined) {
    parts.push(`status=${status}`);
  }
  if (message.length > 0) {
    parts.push(message);
  }
  return parts.join(" ");
}

async function extractBatch(
  batch: readonly PromptMessageItem[],
  system: string,
  llm: LlmClient
): Promise<Map<string, ExtractedReport>> {
  const user = buildUserContent(batch);
  const validIds = new Set(batch.map((item) => item.id));

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const rawText = await llm.generateJson({
        system,
        user,
        jsonSchema: geminiExtractorSchema,
        timeoutMs: EXTRACT_TIMEOUT_MS
      });

      const parsed: unknown = JSON.parse(rawText);
      const validated = ExtractorResponseSchema.safeParse(parsed);
      if (!validated.success) {
        const issues = validated.error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ")
          .replace(/\s+/g, " ")
          .slice(0, 300);
        console.warn(`[extractor] attempt ${attempt + 1} failed: ZodError ${issues}`);
        continue;
      }

      const byId = new Map<string, ExtractedReport>();
      for (const report of validated.data.reports) {
        if (validIds.has(report.id) && !byId.has(report.id)) {
          byId.set(report.id, report);
        }
      }
      return byId;
    } catch (err) {
      console.warn(`[extractor] attempt ${attempt + 1} failed: ${formatSafeError(err)}`);
    }
  }

  return new Map<string, ExtractedReport>();
}

export async function extract(
  items: readonly PromptMessageItem[],
  llm: LlmClient
): Promise<Map<string, ExtractedReport>> {
  const results = new Map<string, ExtractedReport>();
  if (items.length === 0) {
    return results;
  }

  const system = loadPrompt("extractor", 1);

  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = items.slice(i, i + BATCH_SIZE);
    const batchResults = await extractBatch(batch, system, llm);
    for (const [id, report] of batchResults) {
      results.set(id, report);
    }
  }

  return results;
}
