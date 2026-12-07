import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiClient } from "../server/src/triage/llm.js";

describe("createGeminiClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries once without responseJsonSchema when Gemini rejects schema with 400 and "schema"', async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls: Array<{ model: string; hasJsonSchema: boolean; mimeType?: string }> = [];

    const client = createGeminiClient("fake-key", "gemini-primary", {
      sleep: async () => {},
      generateContent: async ({ model, config }) => {
        calls.push({
          model,
          hasJsonSchema: "responseJsonSchema" in config,
          mimeType: config.responseMimeType
        });

        if (calls.length === 1) {
          throw Object.assign(
            new Error("Request contains an invalid argument: schema produces a constraint that has too many states"),
            { status: 400 }
          );
        }

        return { text: '{"reports":[]}' };
      }
    });

    const result = await client.generateJson({
      system: "sys",
      user: "usr",
      jsonSchema: { type: "object" },
      timeoutMs: 5000
    });

    expect(result).toBe('{"reports":[]}');
    expect(calls).toEqual([
      { model: "gemini-primary", hasJsonSchema: true, mimeType: "application/json" },
      { model: "gemini-primary", hasJsonSchema: false, mimeType: "application/json" }
    ]);
    expect(warnSpy).toHaveBeenCalledWith("[llm] schema rejected, retrying in JSON-only mode");
  });

  it("retries 503 and 429 errors with exponential backoff", async () => {
    const delays: number[] = [];
    let attempt = 0;

    const client = createGeminiClient("fake-key", "gemini-primary", {
      baseBackoffMs: 500,
      sleep: async (ms) => {
        delays.push(ms);
      },
      generateContent: async () => {
        attempt++;
        if (attempt === 1) {
          throw Object.assign(new Error("Service unavailable"), { status: 503 });
        }
        if (attempt === 2) {
          throw Object.assign(new Error("Rate limit exceeded"), { status: 429 });
        }
        return { text: '{"reports":[]}' };
      }
    });

    const result = await client.generateJson({
      system: "sys",
      user: "usr",
      jsonSchema: { type: "object" },
      timeoutMs: 5000
    });

    expect(result).toBe('{"reports":[]}');
    expect(attempt).toBe(3);
    expect(delays).toEqual([500, 1000]);
  });

  it("switches to GEMINI_FALLBACK_MODEL when primary model keeps failing with 503/429", async () => {
    const modelsCalled: string[] = [];

    const client = createGeminiClient("fake-key", "gemini-primary", {
      fallbackModel: "gemini-fallback",
      baseBackoffMs: 10,
      sleep: async () => {},
      generateContent: async ({ model }) => {
        modelsCalled.push(model);
        if (model === "gemini-primary") {
          throw Object.assign(new Error("Overloaded"), { status: 503 });
        }
        return { text: '{"reports":[]}' };
      }
    });

    const result = await client.generateJson({
      system: "sys",
      user: "usr",
      jsonSchema: { type: "object" },
      timeoutMs: 5000
    });

    expect(result).toBe('{"reports":[]}');
    expect(modelsCalled).toEqual([
      "gemini-primary",
      "gemini-primary",
      "gemini-primary",
      "gemini-fallback"
    ]);
  });
});
