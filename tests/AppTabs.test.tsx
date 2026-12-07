// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../client/src/App.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App navigation tabs", () => {
  it("supports Triage, Simulate Night, and Trust tabs with keyboard navigation and keeps top disclaimer visible", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ status: "ok" })
      }))
    );

    render(<App />);

    expect(
      screen.getByText(
        "Decision-support prototype, not a real emergency service. In an emergency call 112."
      )
    ).toBeTruthy();

    const triageTab = screen.getByRole("tab", { name: "Triage" });
    const simTab = screen.getByRole("tab", { name: "Simulate Night" });
    const trustTab = screen.getByRole("tab", { name: "Trust" });
    const tablist = screen.getByRole("tablist");

    expect(triageTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Live queue summary")).toBeTruthy();

    // Right arrow -> Simulate Night
    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(simTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/Simulated time 21:00/)).toBeTruthy();
    expect(
      screen.getByText("Press Play to replay the night. Cards appear here as each wave is triaged.")
    ).toBeTruthy();
    expect(screen.getByLabelText("Live queue summary")).toBeTruthy();

    // End -> Trust
    fireEvent.keyDown(tablist, { key: "End" });
    expect(trustTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("heading", { name: "AI pipeline" })).toBeTruthy();

    // Home -> Triage
    fireEvent.keyDown(tablist, { key: "Home" });
    expect(triageTab.getAttribute("aria-selected")).toBe("true");
  });
});
