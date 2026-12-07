// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueuePanel } from "../client/src/components/QueuePanel.js";
import type { QueueItem, TriageMeta } from "../client/src/state/queueReducer.js";
import type { ExtractedReport } from "../server/src/triage/schema.js";

afterEach(() => {
  cleanup();
});

function makeItem(
  id: string,
  urgency: ExtractedReport["urgency"],
  needsVerification = false
): QueueItem {
  return {
    id,
    originalText: `Message ${id}`,
    report: {
      id,
      language: "english",
      location: "Haldia",
      peopleCount: 1,
      injuries: [],
      resourcesNeeded: [],
      urgency,
      confidence: 0.9,
      reason: `Reason for ${id}`,
      evidence: ["Haldia"],
      flags: []
    },
    source: "ai",
    needsVerification,
    verificationReasons: needsVerification ? ["Low confidence"] : [],
    operatorStatus: "Pending"
  };
}

describe("QueuePanel", () => {
  it("renders Critical, High, Medium, Low sections in order with accurate summary counts", () => {
    const items: QueueItem[] = [
      makeItem("m1", "low", false),
      makeItem("m2", "medium", true),
      makeItem("m3", "critical", true),
      makeItem("m4", "high", false)
    ];

    const meta: TriageMeta = {
      promptVersion: "extractor.v1",
      model: "gemini-2.5-flash",
      aiAvailable: true
    };

    render(
      <QueuePanel
        items={items}
        meta={meta}
        onConfirm={vi.fn()}
        onEdit={vi.fn()}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Critical (1)",
      "High (1)",
      "Medium (1)",
      "Low (1)"
    ]);

    expect(screen.getByText("Critical: 1")).toBeTruthy();
    expect(screen.getByText("High: 1")).toBeTruthy();
    expect(screen.getByText("Medium: 1")).toBeTruthy();
    expect(screen.getByText("Low: 1")).toBeTruthy();
    expect(screen.getByText("Needs verification: 2")).toBeTruthy();
    expect(screen.getByText("AI model: gemini-2.5-flash · prompt extractor.v1")).toBeTruthy();
  });

  it('shows "AI unavailable: rule-based estimates" when aiAvailable is false', () => {
    const items: QueueItem[] = [makeItem("m1", "high", true)];
    const meta: TriageMeta = {
      promptVersion: "extractor.v1",
      model: "rule-based",
      aiAvailable: false
    };

    render(
      <QueuePanel
        items={items}
        meta={meta}
        onConfirm={vi.fn()}
        onEdit={vi.fn()}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    expect(screen.getByText("AI unavailable: rule-based estimates")).toBeTruthy();
  });
});
