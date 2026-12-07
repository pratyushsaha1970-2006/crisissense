import { describe, expect, it } from "vitest";
import type { ExtractedReport } from "../server/src/triage/schema.js";
import { TriageCache } from "../server/src/triage/triageService.js";

function makeReport(id: string): ExtractedReport {
  return {
    id,
    language: "english",
    location: "Haldia",
    peopleCount: 2,
    injuries: [],
    resourcesNeeded: ["rescue_boat"],
    urgency: "high",
    confidence: 0.9,
    reason: "People stranded in Haldia.",
    evidence: ["Haldia"],
    flags: []
  };
}

describe("TriageCache", () => {
  it("expires entries after 15-minute TTL", () => {
    let nowMs = 1_000;
    const cache = new TriageCache({
      maxEntries: 200,
      ttlMs: 15 * 60 * 1000,
      now: () => nowMs
    });

    cache.set("k1", {
      report: makeReport("m1"),
      needsVerification: false,
      verificationReasons: [],
      priorityScore: 68,
      responseTarget: "1 hour",
      place: { key: "haldia", name: "Haldia" },
      suggestions: [],
      trace: [],
      modelUsed: "gemini-2.5-flash",
      groundRemovals: 0,
      assertedFacts: 0
    });

    nowMs += 14 * 60 * 1000;
    expect(cache.get("k1")?.modelUsed).toBe("gemini-2.5-flash");

    nowMs += 60 * 1000;
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("enforces max size of 200 entries with LRU eviction", () => {
    const nowMs = 1_000;
    const cache = new TriageCache({
      maxEntries: 200,
      ttlMs: 15 * 60 * 1000,
      now: () => nowMs
    });

    for (let i = 1; i <= 200; i++) {
      cache.set(`key-${i}`, {
        report: makeReport(`m${i}`),
        needsVerification: false,
        verificationReasons: [],
        priorityScore: 68,
        responseTarget: "1 hour",
        place: { key: "haldia", name: "Haldia" },
        suggestions: [],
        trace: [],
        modelUsed: "gemini-2.5-flash",
        groundRemovals: 0,
        assertedFacts: 0
      });
    }
    expect(cache.size).toBe(200);

    // Touch key-1 so key-2 becomes oldest
    expect(cache.get("key-1")).toBeDefined();

    cache.set("key-201", {
      report: makeReport("m201"),
      needsVerification: false,
      verificationReasons: [],
      priorityScore: 68,
      responseTarget: "1 hour",
      place: { key: "haldia", name: "Haldia" },
      suggestions: [],
      trace: [],
      modelUsed: "gemini-2.5-flash",
      groundRemovals: 0,
      assertedFacts: 0
    });

    expect(cache.size).toBe(200);
    expect(cache.get("key-1")).toBeDefined();
    expect(cache.get("key-2")).toBeUndefined();
    expect(cache.get("key-201")).toBeDefined();
  });
});
