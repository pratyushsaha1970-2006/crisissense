import { afterEach, describe, expect, it, vi } from "vitest";
import { extract } from "../server/src/triage/extractor.js";
import { geminiExtractorSchema } from "../server/src/triage/geminiSchema.js";
import type { LlmClient, LlmGenerateJsonArgs } from "../server/src/triage/llm.js";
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

describe("extract safe logging and schema passing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes geminiExtractorSchema to llm.generateJson", async () => {
    const generateJson = vi.fn(async (_args: LlmGenerateJsonArgs) =>
      JSON.stringify({ reports: [] })
    );
    const fakeLlm: LlmClient = { generateJson };

    await extract([{ id: "m1", text: "water rising near Haldia dock" }], fakeLlm);

    expect(generateJson).toHaveBeenCalledTimes(1);
    const firstCallArgs = generateJson.mock.calls[0]?.[0];
    expect(firstCallArgs?.jsonSchema).toBe(geminiExtractorSchema);
  });

  it("logs one safe console.warn line with name, status, and truncated message without leaking prompt or message text", async () => {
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
    await extract([{ id: "m1", text: secretMessage }], fakeLlm);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    const firstLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(firstLine).toContain("[extractor] attempt 1 failed:");
    expect(firstLine).toContain("ApiError");
    expect(firstLine).toContain("status=429");
    expect(firstLine).not.toContain(secretMessage);
    expect(firstLine).not.toContain("Extractor v1");
    expect(firstLine.length).toBeLessThanOrEqual(360);
  });

  it("logs only the first 3 Zod issue paths and messages on schema validation failure", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () =>
        JSON.stringify({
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
        })
      )
    };

    await extract([{ id: "m1", text: "help at Haldia" }], fakeLlm);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    const firstLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(firstLine).toContain("[extractor] attempt 1 failed: ZodError");
    expect(firstLine.split("; ")).toHaveLength(3);
    expect(firstLine).not.toContain("help at Haldia");
  });
});
