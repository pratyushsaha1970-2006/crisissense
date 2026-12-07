import { describe, expect, it } from "vitest";
import {
  NIGHT_SHIFT,
  NightShiftDatasetSchema,
  formatSimTime,
  toSimMinutes
} from "../client/src/data/nightShift.js";

describe("nightShift dataset & time helpers", () => {
  it("converts pre-midnight and post-midnight times cleanly", () => {
    expect(toSimMinutes("21:00")).toBe(0);
    expect(toSimMinutes("23:59")).toBe(179);
    expect(toSimMinutes("00:00")).toBe(180);
    expect(toSimMinutes("05:14")).toBe(494);
    expect(toSimMinutes("05:30")).toBe(510);
    expect(formatSimTime(0)).toBe("21:00");
    expect(formatSimTime(494)).toBe("05:14");
    expect(formatSimTime(510)).toBe("05:30");
  });

  it("loads 6 waves, 36 unique events, <= 10 per wave, strictly increasing times", () => {
    expect(NIGHT_SHIFT.waves).toHaveLength(6);
    const allEvents = NIGHT_SHIFT.waves.flatMap((w) => w.events);
    expect(allEvents).toHaveLength(36);

    const ids = new Set<string>();
    let prev = -1;
    for (const wave of NIGHT_SHIFT.waves) {
      expect(wave.events.length).toBeLessThanOrEqual(10);
      for (const ev of wave.events) {
        expect(ids.has(ev.id)).toBe(false);
        ids.add(ev.id);
        const mins = toSimMinutes(ev.at);
        expect(mins).toBeGreaterThan(prev);
        prev = mins;
      }
    }
  });

  it("uses only fake 9000000xxx phone numbers in messages", () => {
    const allEvents = NIGHT_SHIFT.waves.flatMap((w) => w.events);
    const phoneDigits = allEvents.flatMap((ev) => ev.text.match(/\b\d{10}\b/g) ?? []);
    expect(phoneDigits.length).toBeGreaterThan(0);
    for (const digits of phoneDigits) {
      expect(digits.startsWith("9000000")).toBe(true);
    }
  });

  it("references only existing event IDs in expectedHighlights", () => {
    const allIds = new Set(NIGHT_SHIFT.waves.flatMap((w) => w.events.map((e) => e.id)));
    const { expectedHighlights } = NIGHT_SHIFT;
    for (const [a, b] of [
      ...expectedHighlights.duplicatePairs,
      ...expectedHighlights.crossWaveRelated
    ]) {
      expect(allIds.has(a)).toBe(true);
      expect(allIds.has(b)).toBe(true);
    }
    for (const id of [
      ...expectedHighlights.injection,
      ...expectedHighlights.prank,
      ...expectedHighlights.unknownLocation,
      ...expectedHighlights.vulnerable
    ]) {
      expect(allIds.has(id)).toBe(true);
    }
  });

  it("rejects out-of-order timestamps across midnight", () => {
    const clone = structuredClone(NIGHT_SHIFT);
    clone.waves[2]!.events[1]!.at = "23:55";
    const parsed = NightShiftDatasetSchema.safeParse(clone);
    expect(parsed.success).toBe(false);
  });
});
