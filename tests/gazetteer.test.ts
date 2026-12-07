import { describe, expect, it } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import { matchPlace } from "../server/src/knowledge/gazetteer.js";

describe("gazetteer matchPlace", () => {
  it("matches English aliases and spelling variants case-insensitively", () => {
    expect(matchPlace("near Haldia dock")?.key).toBe("haldia");
    expect(matchPlace("HOLDIA port")?.key).toBe("haldia");
    expect(matchPlace("Mahisadal block")?.key).toBe("mahishadal");
    expect(matchPlace("Kanthi town")?.key).toBe("contai");
  });

  it("matches Bengali and Devanagari script aliases", () => {
    expect(matchPlace("নন্দীগ্রাম")?.key).toBe("nandigram");
    expect(matchPlace("তমলুক")?.key).toBe("tamluk");
    expect(matchPlace("महिषादल")?.key).toBe("mahishadal");
    expect(matchPlace("दीघा")?.key).toBe("digha");
  });

  it("prefers more specific aliases (Durgachak beats Haldia)", () => {
    expect(matchPlace("Durgachak (Haldia)")?.key).toBe("durgachak");
    expect(matchPlace("Durgachak near Haldia")?.key).toBe("durgachak");
    expect(matchPlace("Durgachak")?.key).toBe("durgachak");
  });

  it("returns null for null, empty, or unknown places", () => {
    expect(matchPlace(null)).toBeNull();
    expect(matchPlace("")).toBeNull();
    expect(matchPlace("near the big temple")).toBeNull();
    expect(matchPlace("Kolkata")).toBeNull();
  });

  it("never matches when location is null in labelled set items", () => {
    const dataset = loadLabelledSet();
    for (const item of dataset.items) {
      if (item.expected.location === null) {
        expect(matchPlace(item.expected.location)).toBeNull();
      }
    }
  });
});
