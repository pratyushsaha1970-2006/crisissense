import { describe, expect, it, vi } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import {
  findCandidatePairs,
  run as runDeduper,
  type DeduperItemInput
} from "../server/src/agents/deduper.js";
import { matchPlace } from "../server/src/knowledge/gazetteer.js";
import type { LlmClient } from "../server/src/triage/llm.js";
import type { ExtractedReport } from "../server/src/triage/schema.js";

function makeDeduperItem(
  id: string,
  text: string,
  location: string | null,
  overrides: Partial<ExtractedReport> = {},
  priorityScore = 65
): DeduperItemInput {
  const matched = location ? matchPlace(location) : null;
  return {
    id,
    maskedText: text,
    place: matched ? { key: matched.key, name: matched.name } : null,
    priorityScore,
    report: {
      id,
      language: "english",
      location,
      peopleCount: null,
      injuries: [],
      resourcesNeeded: [],
      urgency: "high",
      confidence: 0.85,
      reason: "Help needed.",
      evidence: location ? [location] : [],
      flags: [],
      ...overrides
    }
  };
}

describe("deduper agent", () => {
  it("never pairs items with null locations across all labelled items", () => {
    const dataset = loadLabelledSet();
    const items: DeduperItemInput[] = dataset.items.map((item, idx) =>
      makeDeduperItem(
        `m${idx + 1}`,
        item.text,
        item.expected.location,
        {
          flags: item.expected.mustFlag
        },
        item.expected.urgency.includes("critical") ? 90 : 60
      )
    );

    const nullIds = new Set(items.filter((i) => i.report.location === null).map((i) => i.id));
    const pairs = findCandidatePairs(items);

    for (const pair of pairs) {
      expect(nullIds.has(pair.a.id)).toBe(false);
      expect(nullIds.has(pair.b.id)).toBe(false);
    }
  });

  it("merges L02 + L36 (identical haldia dock)", async () => {
    const dataset = loadLabelledSet();
    const l02 = dataset.items.find((i) => i.id === "L02")!;
    const l36 = dataset.items.find((i) => i.id === "L36")!;

    const out = await runDeduper(
      [
        makeDeduperItem("m1", l02.text, l02.expected.location, {}, 72),
        makeDeduperItem("m2", l36.text, l36.expected.location, {}, 68)
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual(["m2"]);
    expect(out[1]?.duplicateOf).toBe("m1");
    expect(out[0]?.traceEntry.note).toContain("merged with m2");
  });

  it("merges L01 + L10 (Mahishadal + same as above)", async () => {
    const dataset = loadLabelledSet();
    const l01 = dataset.items.find((i) => i.id === "L01")!;
    const l10 = dataset.items.find((i) => i.id === "L10")!;

    const out = await runDeduper(
      [
        makeDeduperItem("m1", l01.text, l01.expected.location, { urgency: "critical" }, 92),
        makeDeduperItem(
          "m2",
          l10.text,
          l10.expected.location,
          { flags: ["possible_duplicate"] },
          70
        )
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual(["m2"]);
    expect(out[1]?.duplicateOf).toBe("m1");
  });

  it("does NOT merge Mahishadal flood vs Mahishadal fire", async () => {
    const out = await runDeduper(
      [
        makeDeduperItem(
          "m1",
          "Water rising inside house in Mahishadal, 4 people on roof",
          "Mahishadal",
          { resourcesNeeded: ["rescue_boat"] },
          80
        ),
        makeDeduperItem(
          "m2",
          "Fire in shop in Mahishadal market, flames spreading",
          "Mahishadal",
          { resourcesNeeded: ["fire_service"] },
          85
        )
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual([]);
    expect(out[1]?.duplicateOf).toBeNull();
    expect(out[1]?.duplicates).toEqual([]);
  });

  it('AI "different" (same: false) overrides deterministic candidate pair', async () => {
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => ({
        text: JSON.stringify({
          verdicts: [
            {
              pairId: "p1",
              same: false,
              reason: "Different streets in Mahishadal."
            }
          ]
        }),
        modelUsed: "gemini-2.5-flash"
      }))
    };

    const out = await runDeduper(
      [
        makeDeduperItem("m1", "Water rising near Mahishadal school", "Mahishadal", {}, 70),
        makeDeduperItem("m2", "Water rising near Mahishadal market", "Mahishadal", {}, 70)
      ],
      { llm: fakeLlm, useAi: true }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual([]);
    expect(out[1]?.duplicateOf).toBeNull();
    expect(out[1]?.duplicates).toEqual([]);
  });
});
