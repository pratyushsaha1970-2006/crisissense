import { afterEach, describe, expect, it, vi } from "vitest";
import { run as runPrioritizer } from "../server/src/agents/prioritizer.js";
import type { LlmClient } from "../server/src/triage/llm.js";
import type { ExtractedReport } from "../server/src/triage/schema.js";

function makeItem(id: string, text: string, urgency: ExtractedReport["urgency"] = "medium") {
  return {
    id,
    maskedText: text,
    vulnerableGroups: [] as const,
    report: {
      id,
      language: "english" as const,
      location: "Haldia",
      peopleCount: null,
      injuries: [],
      resourcesNeeded: [],
      urgency,
      confidence: 0.85,
      reason: "People need help.",
      evidence: ["Haldia"],
      flags: []
    }
  };
}

describe("prioritizer agent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("applies AI decisions and then guardrails", async () => {
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => ({
        text: JSON.stringify({
          decisions: [
            {
              id: "m1",
              urgency: "medium",
              priorityScore: 45,
              reason: "People stuck with water rising."
            }
          ]
        }),
        modelUsed: "gemini-2.5-flash"
      }))
    };

    const outputs = await runPrioritizer(
      [makeItem("m1", "3 jon chad e atke, jol barche", "medium")],
      { llm: fakeLlm, useAi: true }
    );

    expect(outputs[0]?.urgency).toBe("critical");
    expect(outputs[0]?.responseTarget).toBe("15 min");
    expect(outputs[0]?.reason).toBe("People stuck with water rising.");
    expect(outputs[0]?.traceEntry.source).toBe("ai");
    expect(outputs[0]?.traceEntry.note).toContain("life-safety floor");
  });

  it("falls back to rules.v1 with note on invalid AI JSON", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => ({
        text: "{invalid json",
        modelUsed: "gemini-2.5-flash"
      }))
    };

    const outputs = await runPrioritizer([makeItem("m1", "need food at Haldia", "medium")], {
      llm: fakeLlm,
      useAi: true
    });

    expect(outputs[0]?.urgency).toBe("medium");
    expect(outputs[0]?.traceEntry.source).toBe("rules");
    expect(outputs[0]?.traceEntry.note).toContain("Prioritizer AI unavailable, rules.v1 applied");
  });

  it("calls fake LLM exactly once for 8 items", async () => {
    const items = Array.from({ length: 8 }, (_, idx) =>
      makeItem(`m${idx + 1}`, `need water at Haldia ${idx + 1}`, "medium")
    );

    const generateJson = vi.fn(async () => ({
      text: JSON.stringify({
        decisions: items.map((item) => ({
          id: item.id,
          urgency: "medium",
          priorityScore: 40,
          reason: "Needs drinking water."
        }))
      }),
      modelUsed: "gemini-2.5-flash"
    }));

    const outputs = await runPrioritizer(items, {
      llm: { generateJson },
      useAi: true
    });

    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(outputs).toHaveLength(8);
  });
});
