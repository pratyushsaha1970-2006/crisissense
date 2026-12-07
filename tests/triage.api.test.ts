import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../server/src/app.js";
import type { LlmClient, LlmGenerateJsonArgs } from "../server/src/triage/llm.js";
import type { TriageResult } from "../server/src/triage/schema.js";

interface TriageApiResponseBody {
  results: TriageResult[];
  meta: {
    promptVersion: string;
    model: string;
    aiAvailable: boolean;
  };
}

describe("POST /api/triage", () => {
  it("returns 400 for invalid bodies ({}, [], 51 messages, 1001-char message)", async () => {
    const app = createApp({ llm: null });

    const emptyObjRes = await request(app).post("/api/triage").send({});
    expect(emptyObjRes.status).toBe(400);
    expect(emptyObjRes.body.error).toBe("Invalid request");
    expect(Array.isArray(emptyObjRes.body.details)).toBe(true);

    const emptyArrRes = await request(app).post("/api/triage").send({ messages: [] });
    expect(emptyArrRes.status).toBe(400);

    const tooManyRes = await request(app)
      .post("/api/triage")
      .send({ messages: Array.from({ length: 51 }, (_, i) => `message ${i + 1}`) });
    expect(tooManyRes.status).toBe(400);

    const tooLongRes = await request(app)
      .post("/api/triage")
      .send({ messages: ["a".repeat(1001)] });
    expect(tooLongRes.status).toBe(400);
  });

  it('returns 200 with source "ai" on happy path and masks PII before sending to LLM and returning', async () => {
    const seenPrompts: LlmGenerateJsonArgs[] = [];
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async (args: LlmGenerateJsonArgs) => {
        seenPrompts.push(args);
        return JSON.stringify({
          reports: [
            {
              id: "m1",
              language: "english",
              location: "Haldia dock",
              peopleCount: 2,
              injuries: [],
              resourcesNeeded: ["rescue_boat"],
              urgency: "critical",
              confidence: 0.92,
              reason: "Two people are trapped at Haldia dock.",
              evidence: ["2 people trapped", "Haldia dock"],
              flags: []
            }
          ]
        });
      })
    };

    const app = createApp({ llm: fakeLlm });
    const phone = "+91 98765 43210";
    const res = await request(app)
      .post("/api/triage")
      .send({ messages: [`2 people trapped at Haldia dock, call ${phone}`] });

    expect(res.status).toBe(200);
    const body = res.body as TriageApiResponseBody;
    expect(body.meta.promptVersion).toBe("extractor.v1");
    expect(body.meta.aiAvailable).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].source).toBe("ai");
    expect(body.results[0].originalText).toContain("[PHONE]");
    expect(JSON.stringify(body)).not.toContain(phone);
    expect(JSON.stringify(body)).not.toContain("98765");
    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0].user).not.toContain(phone);
    expect(seenPrompts[0].user).not.toContain("98765");
    expect(seenPrompts[0].user).toContain("[PHONE]");
  });

  it('falls back with source "fallback" and needsVerification true when fake LLM throws', async () => {
    const generateJson = vi.fn(async () => {
      throw new Error("Network failure");
    });
    const fakeLlm: LlmClient = { generateJson };

    const app = createApp({ llm: fakeLlm });
    const res = await request(app)
      .post("/api/triage")
      .send({ messages: ["3 jon atke ache, breathing problem"] });

    expect(res.status).toBe(200);
    const body = res.body as TriageApiResponseBody;
    expect(body.results).toHaveLength(1);
    expect(body.results[0].source).toBe("fallback");
    expect(body.results[0].needsVerification).toBe(true);
    expect(body.results[0].report.urgency).toBe("critical");
    expect(generateJson).toHaveBeenCalledTimes(2);
  });

  it("falls back after invalid JSON twice and calls the fake LLM at most twice per batch", async () => {
    const generateJson = vi.fn(async () => "not valid json {{{");
    const fakeLlm: LlmClient = { generateJson };

    const app = createApp({ llm: fakeLlm });
    const res = await request(app)
      .post("/api/triage")
      .send({ messages: ["water rising at Mahishadal", "need food"] });

    expect(res.status).toBe(200);
    const body = res.body as TriageApiResponseBody;
    expect(body.results).toHaveLength(2);
    expect(body.results.every((r) => r.source === "fallback")).toBe(true);
    expect(body.results.every((r) => r.needsVerification)).toBe(true);
    expect(generateJson).toHaveBeenCalledTimes(2);
  });

  it('gives source "ai" when fake LLM throws a 400 "schema" error once and then returns valid JSON', async () => {
    let calls = 0;
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => {
        calls++;
        if (calls === 1) {
          throw Object.assign(
            new Error("schema produces a constraint that has too many states"),
            { status: 400 }
          );
        }
        return JSON.stringify({
          reports: [
            {
              id: "m1",
              language: "english",
              location: "Haldia dock",
              peopleCount: 2,
              injuries: [],
              resourcesNeeded: ["rescue_boat"],
              urgency: "critical",
              confidence: 0.91,
              reason: "Two people are trapped at Haldia dock.",
              evidence: ["2 people trapped", "Haldia dock"],
              flags: []
            }
          ]
        });
      })
    };

    const app = createApp({ llm: fakeLlm });
    const res = await request(app)
      .post("/api/triage")
      .send({ messages: ["2 people trapped at Haldia dock"] });

    expect(res.status).toBe(200);
    const body = res.body as TriageApiResponseBody;
    expect(calls).toBe(2);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].source).toBe("ai");
  });

  it("configures AI mode cleanly when GEMINI_API_KEY, GEMINI_MODEL, and GEMINI_FALLBACK_MODEL are set", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevModel = process.env.GEMINI_MODEL;
    const prevFallback = process.env.GEMINI_FALLBACK_MODEL;

    process.env.GEMINI_API_KEY = "test-key-not-real";
    process.env.GEMINI_MODEL = "gemini-2.5-flash";
    process.env.GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite";

    try {
      const app = createApp();
      const healthRes = await request(app).get("/api/health");
      expect(healthRes.status).toBe(200);
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;

      if (prevModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = prevModel;

      if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODEL;
      else process.env.GEMINI_FALLBACK_MODEL = prevFallback;
    }
  });
});
