import { describe, expect, it } from "vitest";
import {
  initialQueueState,
  queueReducer,
  selectDashboardStats,
  type TriageMeta
} from "../client/src/state/queueReducer.js";
import type { TriageResult } from "../server/src/triage/schema.js";

function makeResult(overrides: Partial<TriageResult> = {}): TriageResult {
  return {
    id: "m1",
    originalText: "Water rising near Haldia dock",
    report: {
      id: "m1",
      language: "english",
      location: "Haldia dock",
      peopleCount: 2,
      injuries: [],
      resourcesNeeded: ["rescue_boat"],
      urgency: "high",
      confidence: 0.85,
      reason: "Water is rising near Haldia dock.",
      evidence: ["Haldia dock"],
      flags: []
    },
    source: "ai",
    needsVerification: true,
    verificationReasons: ["High urgency needs review"],
    vulnerableGroups: [],
    priorityScore: 68,
    responseTarget: "1 hour",
    place: { key: "haldia", name: "Haldia" },
    placeVerified: false,
    duplicateOf: null,
    duplicates: [],
    mergeReason: null,
    suggestions: [],
    trace: [],
    ...overrides
  };
}

const META: TriageMeta = {
  promptVersion: "extractor.v1",
  aiConfigured: true,
  aiResults: 1,
  fallbackResults: 0,
  modelsUsed: ["gemini-2.5-flash"],
  mode: "ai",
  circuitOpen: false
};

describe("queueReducer", () => {
  it("confirm sets operatorStatus to Confirmed by operator", () => {
    const loaded = queueReducer(initialQueueState, {
      type: "loaded",
      results: [makeResult()],
      meta: META
    });

    expect(loaded.announcement).toContain("AI live · gemini-2.5-flash · prompt extractor.v1");

    const confirmed = queueReducer(loaded, { type: "confirm", id: "m1" });
    expect(confirmed.items[0]?.operatorStatus).toBe("Confirmed by operator");
  });

  it("edit changes urgency, location, peopleCount, sets Edited by operator, and clears needsVerification", () => {
    const loaded = queueReducer(initialQueueState, {
      type: "loaded",
      results: [makeResult()],
      meta: META
    });

    const edited = queueReducer(loaded, {
      type: "edit",
      id: "m1",
      patch: {
        urgency: "critical",
        location: "Mahishadal",
        peopleCount: 4
      }
    });

    expect(edited.items[0]?.report.urgency).toBe("critical");
    expect(edited.items[0]?.report.location).toBe("Mahishadal");
    expect(edited.items[0]?.report.peopleCount).toBe(4);
    expect(edited.items[0]?.operatorStatus).toBe("Edited by operator");
    expect(edited.items[0]?.needsVerification).toBe(false);
    expect(edited.items[0]?.verificationReasons).toEqual([]);
  });

  it("reject then undoReject restores previous operator status", () => {
    const loaded = queueReducer(initialQueueState, {
      type: "loaded",
      results: [makeResult()],
      meta: META
    });
    const confirmed = queueReducer(loaded, { type: "confirm", id: "m1" });
    const rejected = queueReducer(confirmed, { type: "reject", id: "m1" });

    expect(rejected.items[0]?.operatorStatus).toBe("Rejected");

    const restored = queueReducer(rejected, { type: "undoReject", id: "m1" });
    expect(restored.items[0]?.operatorStatus).toBe("Confirmed by operator");
  });

  it("never mutates input state or loaded results", () => {
    const inputResult = makeResult();
    const frozenSnapshot = JSON.stringify(inputResult);

    const state1 = queueReducer(initialQueueState, {
      type: "loaded",
      results: [inputResult],
      meta: META
    });
    const state1Snapshot = JSON.stringify(state1);

    const state2 = queueReducer(state1, {
      type: "edit",
      id: "m1",
      patch: { urgency: "critical", location: null, peopleCount: 9 }
    });
    const state3 = queueReducer(state2, { type: "reject", id: "m1" });
    const state4 = queueReducer(state3, { type: "undoReject", id: "m1" });

    expect(JSON.stringify(inputResult)).toBe(frozenSnapshot);
    expect(JSON.stringify(state1)).toBe(state1Snapshot);
    expect(state4.items[0]?.report.urgency).toBe("critical");
  });

  it("split restores merged items and confirm sets placeVerified true", () => {
    const loaded = queueReducer(initialQueueState, {
      type: "loaded",
      results: [
        makeResult({ id: "m1", duplicates: ["m2"], mergeReason: "same place: Haldia" }),
        makeResult({ id: "m2", duplicateOf: "m1", mergeReason: "same place: Haldia" })
      ],
      meta: META
    });

    const confirmed = queueReducer(loaded, { type: "confirm", id: "m1" });
    expect(confirmed.items[0]?.placeVerified).toBe(true);

    const splitState = queueReducer(confirmed, { type: "split", id: "m1" });
    expect(splitState.items[0]?.duplicates).toEqual([]);
    expect(splitState.items[0]?.mergeReason).toBeNull();
    expect(splitState.items[1]?.duplicateOf).toBeNull();
    expect(splitState.items[1]?.mergeReason).toBeNull();
  });

  it("appended prefixes ids with w<wave>- and preserves existing operator decisions", () => {
    const wave1 = queueReducer(initialQueueState, {
      type: "appended",
      wave: 1,
      results: [makeResult({ id: "m1" })],
      meta: META
    });
    expect(wave1.items[0]?.id).toBe("w1-m1");
    expect(wave1.items[0]?.report.id).toBe("w1-m1");

    const confirmed = queueReducer(wave1, { type: "confirm", id: "w1-m1" });
    const wave2 = queueReducer(confirmed, {
      type: "appended",
      wave: 2,
      results: [
        makeResult({ id: "m1", duplicates: ["m2"] }),
        makeResult({ id: "m2", duplicateOf: "m1" })
      ],
      meta: { ...META, aiResults: 1, fallbackResults: 1, mode: "partial" }
    });

    expect(wave2.items).toHaveLength(3);
    expect(wave2.items[0]?.operatorStatus).toBe("Confirmed by operator");
    expect(wave2.items[1]?.id).toBe("w2-m1");
    expect(wave2.items[1]?.duplicates).toEqual(["w2-m2"]);
    expect(wave2.items[2]?.id).toBe("w2-m2");
    expect(wave2.items[2]?.duplicateOf).toBe("w2-m1");
  });

  it("selectDashboardStats counts open priorities, operator statuses, merged duplicates, and latest batch share", () => {
    const base = queueReducer(initialQueueState, {
      type: "loaded",
      results: [
        makeResult({
          id: "m1",
          needsVerification: false,
          duplicates: ["m2"]
        }),
        makeResult({
          id: "m2",
          duplicateOf: "m1"
        }),
        makeResult({
          id: "m3",
          needsVerification: true,
          report: { ...makeResult().report, id: "m3", urgency: "critical" }
        }),
        makeResult({
          id: "m4",
          needsVerification: false,
          report: { ...makeResult().report, id: "m4", urgency: "low" }
        })
      ],
      meta: { ...META, aiResults: 3, fallbackResults: 1, mode: "partial" }
    });

    const withDecisions = queueReducer(
      queueReducer(base, { type: "confirm", id: "m1" }),
      { type: "reject", id: "m4" }
    );

    const stats = selectDashboardStats(withDecisions);
    expect(stats.open).toEqual({ critical: 1, high: 1, medium: 0, low: 0 });
    expect(stats.needsVerification).toBe(1);
    expect(stats.confirmed).toBe(1);
    expect(stats.rejected).toBe(1);
    expect(stats.mergedDuplicates).toBe(1);
    expect(stats.latestBatch).toEqual({
      aiResults: 3,
      fallbackResults: 1,
      total: 4,
      aiPercent: 75,
      backupPercent: 25,
      mode: "partial"
    });
  });

  it("appended attaches cross-wave duplicateOf to existing card duplicates, increments mergedDuplicates, and supports split", () => {
    const wave4 = queueReducer(initialQueueState, {
      type: "appended",
      wave: 4,
      results: [makeResult({ id: "m1" })],
      meta: META
    });

    const wave6 = queueReducer(wave4, {
      type: "appended",
      wave: 6,
      results: [
        makeResult({
          id: "m3",
          duplicateOf: "w4-m1",
          mergeReason: "same place: Nandigram"
        })
      ],
      meta: META
    });

    expect(wave6.items[0]?.id).toBe("w4-m1");
    expect(wave6.items[0]?.duplicates).toEqual(["w6-m3"]);
    expect(wave6.items[0]?.mergeReason).toBe("same place: Nandigram");
    expect(wave6.items[1]?.id).toBe("w6-m3");
    expect(wave6.items[1]?.duplicateOf).toBe("w4-m1");
    expect(selectDashboardStats(wave6).mergedDuplicates).toBe(1);

    const afterSplit = queueReducer(wave6, { type: "split", id: "w4-m1" });
    expect(afterSplit.items[0]?.duplicates).toEqual([]);
    expect(afterSplit.items[1]?.duplicateOf).toBeNull();
    expect(selectDashboardStats(afterSplit).mergedDuplicates).toBe(0);
  });
});
