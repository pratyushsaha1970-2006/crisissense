import { describe, expect, it } from "vitest";
import { maskPII } from "../server/src/security/pii.js";

describe("maskPII", () => {
  it("masks URLs, emails, UPI IDs, Aadhaar numbers, Indian mobiles, and STD landlines in order", () => {
    expect(maskPII("Visit https://example.org/help or www.test.in/a.")).toBe(
      "Visit [URL] or [URL]."
    );
    expect(maskPII("Email a.b@gmail.com for help")).toBe("Email [EMAIL] for help");
    expect(maskPII("Pay via name@okaxis or 9876543210@ybl")).toBe("Pay via [UPI] or [UPI]");
    expect(maskPII("Aadhaar 1234 5678 9012 or 1234-5678-9012 or 123456789012")).toBe(
      "Aadhaar [AADHAAR] or [AADHAAR] or [AADHAAR]"
    );
    expect(maskPII("Call +91 98765 43210, 09876543210, 9876543210, or 98765-43210")).toBe(
      "Call [PHONE], [PHONE], [PHONE], or [PHONE]"
    );
    expect(maskPII("Landline 033 2244 5566, 033-22445566, 03224 252525")).toBe(
      "Landline [PHONE], [PHONE], [PHONE]"
    );
  });

  it("does not mask normal counts, years, ranges, or Bengali/Devanagari digits", () => {
    const samples = [
      "3 jon trapped near Haldia dock",
      "40 log hain Sutahata school me",
      "120 jon in relief camp, 2 din se khana nahi",
      "Flood update 2026: around 20-25 people waiting",
      "আমরা ৫ জন ছাদে আটকে আছি ১২৩৪৫৬৭৮৯০",
      "तमलुक में १ आदमी और १२३४५६७८९०"
    ];

    for (const sample of samples) {
      expect(maskPII(sample)).toBe(sample);
    }
  });
});
