// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DashboardStrip } from "../client/src/components/DashboardStrip.js";
import type { DashboardStats } from "../client/src/state/queueReducer.js";

afterEach(() => {
  cleanup();
});

describe("DashboardStrip", () => {
  it("renders a <dl> with open priority counts, statuses, merged duplicates, and latest batch share", () => {
    const stats: DashboardStats = {
      open: { critical: 2, high: 4, medium: 1, low: 0 },
      needsVerification: 3,
      confirmed: 5,
      rejected: 1,
      mergedDuplicates: 2,
      latestBatch: {
        aiResults: 6,
        fallbackResults: 2,
        total: 8,
        aiPercent: 75,
        backupPercent: 25,
        mode: "partial"
      }
    };

    const { container } = render(<DashboardStrip stats={stats} />);
    expect(container.querySelector("dl")).not.toBeNull();
    expect(screen.getByText("Critical (open)").nextElementSibling?.textContent).toBe("2");
    expect(screen.getByText("Needs verification").nextElementSibling?.textContent).toBe("3");
    expect(screen.getByText("Confirmed").nextElementSibling?.textContent).toBe("5");
    expect(screen.getByText("Rejected").nextElementSibling?.textContent).toBe("1");
    expect(screen.getByText("Merged duplicates").nextElementSibling?.textContent).toBe("2");
    expect(screen.getByText("6 AI (75%) · 2 Backup (25%)")).toBeTruthy();
  });
});
