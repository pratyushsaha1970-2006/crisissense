import { afterEach, describe, expect, it, vi } from "vitest";
import { CircuitBreaker } from "../server/src/triage/circuitBreaker.js";
import { extract } from "../server/src/triage/extractor.js";
import { geminiExtractorSchema } from "../server/src/triage/geminiSchema.js";
import type {
  LlmClient,
  LlmGenerateJsonArgs,
  LlmGenerateJsonResult
} from "../server/src/triage/llm.js";
import { ExtractedReportSchema } from "../server/src/triage/schema.js";

describe("geminiExtractorSchema", () => {
  it("has the exact same property names as ExtractedReportSchema", () => {
    const schemaProps = Object.keys(geminiExtractorSchema.properties.reports.items.properties).sort();
    const requiredProps = [...geminiExtractorSchema.properties.reports.items.required].sort();
    const zodProps = Object.keys(ExtractedReportSchema.shape).sort();

    expect(schemaProps).toEqual(zodProps);
    expect(requiredProps).toEqual(zodProps);
  });
});

describe("extract batching, concurrency, circuit breaker, and safe logging", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("passes geminiExtractorSchema to llm.generateJson", async () => {
    const generateJson = vi.fn(async (_args: LlmGenerateJsonArgs) => ({
      text: JSON.stringify({ reports: [] }),
      modelUsed: "gemini-2.5-flash"
    }));
    const fakeLlm: LlmClient = { generateJson };

    const summary = await extract([{ id: "m1", text: "water rising near Haldia dock" }], fakeLlm);

    expect(generateJson).toHaveBeenCalledTimes(1);
    const firstCallArgs = generateJson.mock.calls[0]?.[0];
    expect(firstCallArgs?.jsonSchema).toBe(geminiExtractorSchema);
    expect(summary.modelsUsed).toEqual(["gemini-2.5-flash"]);
  });

  it("splits 10 messages into 3 batches (4, 4, 2) and runs at most 3 concurrent calls", async () => {
    let activeCalls = 0;
    let maxConcurrent = 0;
    const batchSizes: number[] = [];

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async (args: LlmGenerateJsonArgs) => {
        activeCalls += 1;
        maxConcurrent = Math.max(maxConcurrent, activeCalls);

        const ids = Array.from(args.user.matchAll(/<message id="(m\d+)">/g)).map((m) => m[1]!);
        batchSizes.push(ids.length);

        await new Promise((resolve) => setTimeout(resolve, 15));
        activeCalls -= 1;

        return {
          text: JSON.stringify({
            reports: ids.map((id) => ({
              id,
              language: "english",
              location: "Haldia",
              peopleCount: 1,
              injuries: [],
              resourcesNeeded: [],
              urgency: "high",
              confidence: 0.9,
              reason: "Water rising in Haldia.",
              evidence: ["Haldia"],
              flags: []
            }))
          }),
          modelUsed: "gemini-2.5-flash"
        };
      })
    };

    const items = Array.from({ length: 10 }, (_, idx) => ({
      id: `m${idx + 1}`,
      text: `help in Haldia ${idx + 1}`
    }));

    const summary = await extract(items, fakeLlm, { staggerMs: 0 });

    expect(batchSizes.sort((a, b) => b - a)).toEqual([4, 4, 2]);
    expect(maxConcurrent).toBeLessThanOrEqual(3);
    expect(summary.reports.size).toBe(10);
  });

  it("staggers parallel batch starts by 1000 ms", async () => {
    vi.useFakeTimers();
    const startTimes: number[] = [];

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async (args: LlmGenerateJsonArgs) => {
        startTimes.push(Date.now());
        const ids = Array.from(args.user.matchAll(/<message id="(m\d+)">/g)).map((m) => m[1]!);
        return {
          text: JSON.stringify({
            reports: ids.map((id) => ({
              id,
              language: "english",
              location: "Haldia",
              peopleCount: 1,
              injuries: [],
              resourcesNeeded: [],
              urgency: "high",
              confidence: 0.9,
              reason: "Water rising in Haldia.",
              evidence: ["Haldia"],
              flags: []
            }))
          }),
          modelUsed: "gemini-2.5-flash"
        };
      })
    };

    const items = Array.from({ length: 10 }, (_, idx) => ({
      id: `m${idx + 1}`,
      text: `help in Haldia ${idx + 1}`
    }));

    const promise = extract(items, fakeLlm);
    await vi.advanceTimersByTimeAsync(2_000);
    const summary = await promise;

    expect(summary.reports.size).toBe(10);
    expect(startTimes).toHaveLength(3);
    expect(startTimes[1]! - startTimes[0]!).toBe(1_000);
    expect(startTimes[2]! - startTimes[0]!).toBe(2_000);
  });

  it("splits a failed batch of 4 into 4 single calls and falls back only on still-failing ones", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const callSizes: number[] = [];

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async (args: LlmGenerateJsonArgs) => {
        const ids = Array.from(args.user.matchAll(/<message id="(m\d+)">/g)).map((m) => m[1]!);
        callSizes.push(ids.length);

        if (ids.length === 4 || ids[0] === "m3") {
          throw Object.assign(new Error("503 Unavailable"), { status: 503 });
        }

        return {
          text: JSON.stringify({
            reports: ids.map((id) => ({
              id,
              language: "english",
              location: "Haldia",
              peopleCount: 1,
              injuries: [],
              resourcesNeeded: [],
              urgency: "high",
              confidence: 0.9,
              reason: "Help in Haldia.",
              evidence: ["Haldia"],
              flags: []
            }))
          }),
          modelUsed: "gemini-2.5-flash"
        };
      })
    };

    const items = Array.from({ length: 4 }, (_, idx) => ({
      id: `m${idx + 1}`,
      text: `help in Haldia ${idx + 1}`
    }));

    const summary = await extract(items, fakeLlm, { requestBudgetMs: 40_000 });
    expect(callSizes).toEqual([4, 1, 1, 1, 1]);
    expect(summary.reports.has("m1")).toBe(true);
    expect(summary.reports.has("m2")).toBe(true);
    expect(summary.reports.has("m3")).toBe(false);
    expect(summary.reports.has("m4")).toBe(true);
  });

  it("opens circuit breaker after 3 failed batches, skips AI while open, half-opens after 60s, and closes on success", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let nowMs = 10_000;
    const breaker = new CircuitBreaker({ now: () => nowMs });
    let shouldFail = true;

    const generateJson = vi.fn(async (args: LlmGenerateJsonArgs) => {
      if (shouldFail) {
        throw Object.assign(new Error("UNAVAILABLE"), { status: 503 });
      }
      const ids = Array.from(args.user.matchAll(/<message id="(m\d+)">/g)).map((m) => m[1]!);
      return {
        text: JSON.stringify({
          reports: ids.map((id) => ({
            id,
            language: "english",
            location: "Haldia",
            peopleCount: null,
            injuries: [],
            resourcesNeeded: [],
            urgency: "medium",
            confidence: 0.8,
            reason: "Needs help at Haldia.",
            evidence: ["Haldia"],
            flags: []
          }))
        }),
        modelUsed: "gemini-2.5-flash"
      };
    });

    const fakeLlm: LlmClient = { generateJson };

    // 12 messages = 3 batches of 4; budget < 10s prevents split-on-failure; all 3 fail -> circuit opens
    const batchOf12 = Array.from({ length: 12 }, (_, idx) => ({
      id: `m${idx + 1}`,
      text: `help at Haldia ${idx + 1}`
    }));
    const firstSummary = await extract(batchOf12, fakeLlm, {
      circuitBreaker: breaker,
      staggerMs: 0,
      requestBudgetMs: 5_000
    });
    expect(firstSummary.circuitOpen).toBe(true);
    expect(generateJson).toHaveBeenCalledTimes(3);

    // While open, fake LLM is not called at all
    const skippedSummary = await extract([{ id: "m1", text: "help at Haldia" }], fakeLlm, {
      circuitBreaker: breaker,
      staggerMs: 0
    });
    expect(skippedSummary.circuitOpen).toBe(true);
    expect(skippedSummary.reports.size).toBe(0);
    expect(generateJson).toHaveBeenCalledTimes(3);

    // Advance 60s -> half-open -> succeeds -> closes circuit
    nowMs += 60_000;
    shouldFail = false;
    const recoveredSummary = await extract([{ id: "m1", text: "help at Haldia" }], fakeLlm, {
      circuitBreaker: breaker,
      staggerMs: 0
    });
    expect(recoveredSummary.circuitOpen).toBe(false);
    expect(recoveredSummary.reports.size).toBe(1);
    expect(breaker.getState()).toBe("closed");
    expect(generateJson).toHaveBeenCalledTimes(4);
  });

  it("logs one safe console.warn line with model/batch/attempt/reason without leaking prompt or message text", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const longDetail = "x".repeat(400);
    const err = Object.assign(new Error(`Upstream error: ${longDetail}`), {
      name: "ApiError",
      status: 429
    });

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => {
        throw err;
      })
    };

    const secretMessage = "SECRET_CITIZEN_TEXT_DO_NOT_LOG";
    await extract([{ id: "m1", text: secretMessage }], fakeLlm, { requestBudgetMs: 5_000 });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const firstLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(firstLine).toContain("[extractor]");
    expect(firstLine).toContain("attempt=1");
    expect(firstLine).toContain("status=429");
    expect(firstLine).not.toContain(secretMessage);
    expect(firstLine).not.toContain("Extractor v1");
  });

  it("logs only the first 3 Zod issue paths and messages on schema validation failure", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => ({
        text: JSON.stringify({
          reports: [
            {
              id: "",
              language: "klingon",
              location: "x",
              peopleCount: -1,
              injuries: [],
              resourcesNeeded: [],
              urgency: "urgent",
              confidence: 2,
              reason: "",
              evidence: [],
              flags: []
            }
          ]
        }),
        modelUsed: "gemini-2.5-flash"
      }))
    };

    await extract([{ id: "m1", text: "help at Haldia" }], fakeLlm);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    const firstLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(firstLine).toContain("ZodError");
    expect(firstLine).toContain("model=gemini-2.5-flash");
    expect(firstLine.split("; ")).toHaveLength(3);
    expect(firstLine).not.toContain("help at Haldia");
  });

  it("stops remaining batches when request budget expires", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(
        () =>
          new Promise<LlmGenerateJsonResult>((resolve) => {
            setTimeout(() => {
              resolve({ text: JSON.stringify({ reports: [] }), modelUsed: "gemini-2.5-flash" });
            }, 200);
          })
      )
    };

    const items = Array.from({ length: 8 }, (_, idx) => ({
      id: `m${idx + 1}`,
      text: `help at Haldia ${idx + 1}`
    }));

    const summary = await extract(items, fakeLlm, { requestBudgetMs: 25 });
    expect(summary.reports.size).toBe(0);
  });
});
