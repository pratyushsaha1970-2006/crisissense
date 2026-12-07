import { describe, expect, it } from "vitest";
import { maskPII } from "../server/src/triage/pii.js";

describe("maskPII", () => {
  it("masks Indian phone numbers with +91, bare 10-digit numbers, and emails", () => {
    const input =
      "Call +91 98765 43210 or 9876543210 immediately, email a.b@gmail.com for details.";
    const masked = maskPII(input);

    expect(masked).not.toContain("+91 98765 43210");
    expect(masked).not.toContain("9876543210");
    expect(masked).not.toContain("a.b@gmail.com");
    expect(masked).toBe("Call [PHONE] or [PHONE] immediately, email [EMAIL] for details.");
  });

  it("leaves normal text and short numbers untouched", () => {
    const input = "3 jon trapped near Haldia dock, water rising to 5 feet since 2026-12-07 13:55";
    expect(maskPII(input)).toBe(input);
  });
});
