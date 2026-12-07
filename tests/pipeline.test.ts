import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPipeline, TriageCache } from "../server/src/agents/pipeline.js";
import { AGENT_REGISTRY } from "../server/src/agents/registry.js";
import type { LlmGenerateJsonArgs } from "../server/src/triage/llm.js";

function makeSmartFakeLlm() {
  const generateJson = vi.fn(async (args: LlmGenerateJsonArgs) => {
    if (args.user.includes("<message id=")) {
      const ids = Array.from(args.user.matchAll(/<message id="(m\d+)">/g)).map((m) => m[1]!);
      return {
        text: JSON.stringify({
          reports: ids.map((id) => ({
            id,
            language: "english",
            location: "Haldia",
            peopleCount: 2,
            injuries: [],
            resourcesNeeded: ["rescue_boat"],
            urgency: "high",
            confidence: 0.9,
            reason: "Two people stranded in Haldia.",
            evidence: ["Haldia", "2"],
            flags: []
          }))
        }),
        modelUsed: "gemini-primary"
      };
    }

    if (args.user.includes("<reports>")) {
      const ids = Array.from(args.user.matchAll(/"id":"(m\d+)"/g)).map((m) => m[1]!);
      return {
        text: JSON.stringify({
          decisions: ids.map((id) => ({
            id,
            urgency: "high",
            priorityScore: 68,
            reason: "Two people stranded in Haldia."
          }))
        }),
        modelUsed: "gemini-primary"
      };
    }

    if (args.user.includes("<pairs>")) {
      const pairIds = Array.from(args.user.matchAll(/"pairId":"(p\d+)"/g)).map((m) => m[1]!);
      return {
        text: JSON.stringify({
          verdicts: pairIds.map((pairId) => ({
            pairId,
            same: false,
            reason: "Different sub-areas."
          }))
        }),
        modelUsed: "gemini-primary"
      };
    }

    if (args.user.includes("<incidents>")) {
      const ids = Array.from(args.user.matchAll(/"id":"(m\d+)"/g)).map((m) => m[1]!);
      return {
        text: JSON.stringify({
          plans: ids.map((id) => ({
            id,
            suggestions: [
              { unitId: "water_rescue_boat", rationale: "Water rescue needed." }
            ]
          }))
        }),
        modelUsed: "gemini-primary"
      };
    }

    const ids = Array.from(args.user.matchAll(/"id":"(m\d+)"/g)).map((m) => m[1]!);
    return {
      text: JSON.stringify({
        audits: ids.map((id) => ({
          id,
          verdict: "pass",
          issues: []
        }))
      }),
      modelUsed: "gemini-primary"
    };
  });

  return { generateJson };
}

describe("agent pipeline & registry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.PIPELINE_AI_AGENTS;
  });

  it("trace has 5 entries in order with versions and 8 messages make at most 2 extractor + 4 agent calls", async () => {
    const fakeLlm = makeSmartFakeLlm();
    const messages = Array.from({ length: 8 }, (_, idx) => `2 people stranded in Haldia ${idx + 1}`);

    const output = await runPipeline(messages, fakeLlm, {
      cache: new TriageCache(),
      extractOptions: { staggerMs: 0 }
    });

    expect(fakeLlm.generateJson.mock.calls.length).toBeLessThanOrEqual(6);
    expect(fakeLlm.generateJson).toHaveBeenCalledTimes(6);
    expect(output.results).toHaveLength(8);
    expect(output.results[0]?.trace.map((t) => `${t.agent}:${t.version}`)).toEqual([
      "Extractor:v1",
      "Prioritizer:v1",
      "Deduper:v1",
      "Planner:v1",
      "Auditor:v1"
    ]);
    expect(output.results[0]?.place).toEqual({ key: "haldia", name: "Haldia" });
    expect(output.results[0]?.placeVerified).toBe(false);
    expect(output.results[0]?.suggestions[0]?.unitId).toBe("water_rescue_boat");
    expect(output.results[0]?.priorityScore).toBeGreaterThanOrEqual(60);
    expect(output.results[0]?.responseTarget).toBe("1 hour");
  });

  it("PIPELINE_AI_AGENTS=off runs only extractor AI calls and rules for Prioritizer, Deduper, Planner, and Auditor", async () => {
    process.env.PIPELINE_AI_AGENTS = "off";
    const fakeLlm = makeSmartFakeLlm();
    const messages = Array.from({ length: 8 }, (_, idx) => `2 people stranded in Haldia ${idx + 1}`);

    const output = await runPipeline(messages, fakeLlm, {
      cache: new TriageCache(),
      extractOptions: { staggerMs: 0 }
    });

    expect(fakeLlm.generateJson).toHaveBeenCalledTimes(2);
    expect(output.results[0]?.trace.map((t) => t.source)).toEqual([
      "ai",
      "rules",
      "rules",
      "rules",
      "rules"
    ]);
  });

  it("registry lists extractor, prioritizer, deduper, planner, auditor with version 1 and existing prompt files", () => {
    expect(AGENT_REGISTRY.map((a) => a.agent)).toEqual([
      "extractor",
      "prioritizer",
      "deduper",
      "planner",
      "auditor"
    ]);
    for (const entry of AGENT_REGISTRY) {
      expect(entry.version).toBe(1);
      const fullPath = path.join(process.cwd(), entry.promptFile);
      expect(fs.existsSync(fullPath), entry.promptFile).toBe(true);
    }
  });
});
