// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IncidentCard } from "../client/src/components/IncidentCard.js";
import type { QueueItem } from "../client/src/state/queueReducer.js";

afterEach(() => {
  cleanup();
});

function makeItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: "m2",
    originalText: "<img src=x onerror=alert(1)>",
    report: {
      id: "m2",
      language: "english",
      location: null,
      peopleCount: null,
      injuries: [],
      resourcesNeeded: ["rescue_boat"],
      urgency: "critical",
      confidence: 0.45,
      reason: "People trapped in rising water.",
      evidence: [],
      flags: []
    },
    source: "fallback",
    needsVerification: true,
    verificationReasons: ["Rule-based fallback used", "critical urgency without a verified location"],
    operatorStatus: "Pending",
    ...overrides
  };
}

describe("IncidentCard", () => {
  it('renders "Unknown" when location is null and renders XSS payload as literal text without an <img> element', () => {
    render(
      <IncidentCard
        item={makeItem()}
        onConfirm={vi.fn()}
        onEdit={vi.fn()}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    const unknowns = screen.getAllByText("Unknown");
    expect(unknowns.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows Needs human verification badge and verification reasons", () => {
    render(
      <IncidentCard
        item={makeItem()}
        onConfirm={vi.fn()}
        onEdit={vi.fn()}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    expect(screen.getByText("Needs human verification")).toBeTruthy();
    expect(screen.getByText("Rule-based fallback used")).toBeTruthy();
    expect(screen.getByText("critical urgency without a verified location")).toBeTruthy();
  });

  it("rejects people = -1 and 2.5 in the inline Edit form", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();

    render(
      <IncidentCard
        item={makeItem()}
        onConfirm={vi.fn()}
        onEdit={onEdit}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: "Edit report m2" }));
    const peopleInput = screen.getByLabelText("People (empty = Unknown)");

    await user.clear(peopleInput);
    await user.type(peopleInput, "-1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();

    await user.clear(peopleInput);
    await user.type(peopleInput, "2.5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();

    await user.clear(peopleInput);
    await user.type(peopleInput, "3");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onEdit).toHaveBeenCalledWith("m2", {
      urgency: "critical",
      location: null,
      peopleCount: 3
    });
  });

  it("exposes accessible names on operator buttons", () => {
    render(
      <IncidentCard
        item={makeItem()}
        onConfirm={vi.fn()}
        onEdit={vi.fn()}
        onReject={vi.fn()}
        onUndoReject={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Confirm report m2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit report m2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject report m2" })).toBeTruthy();
  });
});
