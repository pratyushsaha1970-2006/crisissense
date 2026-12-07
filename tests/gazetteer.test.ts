import { describe, expect, it } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import { findPlaceInText, matchPlace } from "../server/src/knowledge/gazetteer.js";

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

describe("gazetteer findPlaceInText", () => {
  it("returns matched alias in original casing and script, preferring longer aliases", () => {
    expect(findPlaceInText("URGENT!!! water in house near haldia dock pls help")).toBe("haldia");
    expect(findPlaceInText("Water entering houses near Haldia dock")).toBe("Haldia");
    expect(findPlaceInText("Durgachak near Haldia flooded")).toBe("Durgachak");
    expect(findPlaceInText("নন্দীগ্রাম এলাকায় জল")).toBe("নন্দীগ্রাম");
  });

  it("returns null when no gazetteer alias is in the text", () => {
    expect(findPlaceInText("near the big temple water everywhere")).toBeNull();
    expect(findPlaceInText("Someone is trapped")).toBeNull();
    expect(findPlaceInText("")).toBeNull();
  });
});

describe("gazetteer case endings", () => {
  it("matches Bengali and 6+ letter romanized case endings, while rejecting Moynar for 5-letter moyna", () => {
    expect(matchPlace("নন্দীগ্রামে")?.key).toBe("nandigram");
    expect(findPlaceInText("নন্দীগ্রামে বাঁধ ভেঙে গেছে")).toBe("নন্দীগ্রাম");
    expect(matchPlace("Contaite")?.key).toBe("contai");
    expect(findPlaceInText("Contaite deyal bhengeche")).toBe("Contai");
    expect(matchPlace("Haldiar")?.key).toBe("haldia");
    expect(findPlaceInText("Haldiar kache jol")).toBe("Haldia");

    // Choice documented in gazetteer.ts: glued romanized endings require >= 6 letters
    // (> 5 letters) so 5-letter alias "moyna" does not match "Moynar".
    expect(matchPlace("Moynar")).toBeNull();
    expect(findPlaceInText("Moynar pashe")).toBeNull();
  });
});
