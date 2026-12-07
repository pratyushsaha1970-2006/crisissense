import { describe, expect, it, vi } from "vitest";
import { loadLabelledSet } from "../scripts/eval.js";
import {
  findCandidatePairs,
  run as runDeduper,
  type DeduperItemInput
} from "../server/src/agents/deduper.js";
import { matchPlace } from "../server/src/knowledge/gazetteer.js";
import type { LlmClient, LlmGenerateJsonArgs } from "../server/src/triage/llm.js";
import type { ExtractedReport } from "../server/src/triage/schema.js";

function makeDeduperItem(
  id: string,
  text: string,
  location: string | null,
  overrides: Partial<ExtractedReport> = {},
  priorityScore = 65
): DeduperItemInput {
  const matched = location ? matchPlace(location) : null;
  return {
    id,
    maskedText: text,
    place: matched ? { key: matched.key, name: matched.name } : null,
    priorityScore,
    report: {
      id,
      language: "english",
      location,
      peopleCount: null,
      injuries: [],
      resourcesNeeded: [],
      urgency: "high",
      confidence: 0.85,
      reason: "Help needed.",
      evidence: location ? [location] : [],
      flags: [],
      ...overrides
    }
  };
}

describe("deduper agent", () => {
  it("never pairs items with null locations across all labelled items", () => {
    const dataset = loadLabelledSet();
    const items: DeduperItemInput[] = dataset.items.map((item, idx) =>
      makeDeduperItem(
        `m${idx + 1}`,
        item.text,
        item.expected.location,
        {
          flags: item.expected.mustFlag
        },
        item.expected.urgency.includes("critical") ? 90 : 60
      )
    );

    const nullIds = new Set(items.filter((i) => i.report.location === null).map((i) => i.id));
    const pairs = findCandidatePairs(items);

    for (const pair of pairs) {
      expect(nullIds.has(pair.a.id)).toBe(false);
      expect(nullIds.has(pair.b.id)).toBe(false);
    }
  });

  it("merges L02 + L36 (identical haldia dock)", async () => {
    const dataset = loadLabelledSet();
    const l02 = dataset.items.find((i) => i.id === "L02")!;
    const l36 = dataset.items.find((i) => i.id === "L36")!;

    const out = await runDeduper(
      [
        makeDeduperItem("m1", l02.text, l02.expected.location, {}, 72),
        makeDeduperItem("m2", l36.text, l36.expected.location, {}, 68)
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual(["m2"]);
    expect(out[1]?.duplicateOf).toBe("m1");
    expect(out[0]?.traceEntry.note).toBe(
      "merged 1 report (same place, same incident: flood water)"
    );
    expect(out[0]?.batchStats).toEqual({ pairsChecked: 1, merged: 1 });
  });

  it("merges L01 + L10 (Mahishadal + same as above)", async () => {
    const dataset = loadLabelledSet();
    const l01 = dataset.items.find((i) => i.id === "L01")!;
    const l10 = dataset.items.find((i) => i.id === "L10")!;

    const out = await runDeduper(
      [
        makeDeduperItem("m1", l01.text, l01.expected.location, { urgency: "critical" }, 92),
        makeDeduperItem(
          "m2",
          l10.text,
          l10.expected.location,
          { flags: ["possible_duplicate"] },
          70
        )
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual(["m2"]);
    expect(out[1]?.duplicateOf).toBe("m1");
  });

  it("does NOT merge Mahishadal flood vs Mahishadal fire", async () => {
    const out = await runDeduper(
      [
        makeDeduperItem(
          "m1",
          "Water rising inside house in Mahishadal, 4 people on roof",
          "Mahishadal",
          { resourcesNeeded: ["rescue_boat"] },
          80
        ),
        makeDeduperItem(
          "m2",
          "Fire in shop in Mahishadal market, flames spreading",
          "Mahishadal",
          { resourcesNeeded: ["fire_service"] },
          85
        )
      ],
      { llm: null, useAi: false }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual([]);
    expect(out[1]?.duplicateOf).toBeNull();
    expect(out[1]?.duplicates).toEqual([]);
  });

  it('AI "different" (same: false) overrides deterministic candidate pair', async () => {
    const fakeLlm: LlmClient = {
      generateJson: vi.fn(async () => ({
        text: JSON.stringify({
          verdicts: [
            {
              pairId: "p1",
              same: false,
              reason: "Different streets in Mahishadal."
            }
          ]
        }),
        modelUsed: "gemini-2.5-flash"
      }))
    };

    const out = await runDeduper(
      [
        makeDeduperItem("m1", "Water rising near Mahishadal school", "Mahishadal", {}, 70),
        makeDeduperItem("m2", "Water rising near Mahishadal market", "Mahishadal", {}, 70)
      ],
      { llm: fakeLlm, useAi: true }
    );

    expect(out[0]?.duplicateOf).toBeNull();
    expect(out[0]?.duplicates).toEqual([]);
    expect(out[1]?.duplicateOf).toBeNull();
    expect(out[1]?.duplicates).toEqual([]);
  });

  it("pairs night-shift duplicates (n07+n08, n09+n12, n13+n16, n20+n23), skips n04/n17, and does not rule-merge n15+n29 unless flagged", async () => {
    const nightItems: DeduperItemInput[] = [
      makeDeduperItem("n04", "Is the cyclone coming tonight??", null),
      makeDeduperItem(
        "n07",
        "নন্দীগ্রামে জল ঢুকছে বাড়িতে, ৫ জন আটকে আছি, বাচ্চা আছে সাথে",
        "নন্দীগ্রাম",
        { peopleCount: 5, resourcesNeeded: ["rescue_boat"] },
        90
      ),
      makeDeduperItem(
        "n08",
        "Nandigram e amader barite jol dhukche, 5 jon atke achi, bacha ache. plz boat pathan",
        "Nandigram",
        { peopleCount: 5, resourcesNeeded: ["rescue_boat"] },
        88
      ),
      makeDeduperItem(
        "n09",
        "Geonkhali ghat ke paas ek naav palat gayi, 3 log laapata hain!!",
        "Geonkhali ghat",
        { peopleCount: 3, resourcesNeeded: ["rescue_boat"] },
        92
      ),
      makeDeduperItem(
        "n12",
        "Boat capsized near Geonkhali ghat, 3 fishermen missing, people searching with torches",
        "Geonkhali ghat",
        { peopleCount: 3, resourcesNeeded: ["rescue_boat"] },
        90
      ),
      makeDeduperItem(
        "n13",
        "Wall collapsed on a hut in Contai, 2 people trapped under debris, one is bleeding badly",
        "Contai",
        { peopleCount: 2, resourcesNeeded: ["fire_service", "ambulance"] },
        92
      ),
      makeDeduperItem(
        "n16",
        "Contai te deyal bhenge 2 jon chapa poreche, rokto berocche, taratari ambulance chai",
        "Contai",
        { peopleCount: 2, resourcesNeeded: ["ambulance"] },
        90
      ),
      makeDeduperItem("n17", "my cousin says there is flooding somewhere near the river", null),
      makeDeduperItem(
        "n20",
        "Haldia dock area: chemical smell after tank wall damage, workers feeling dizzy, 6 people",
        "Haldia dock",
        { peopleCount: 6, resourcesNeeded: ["fire_service", "ambulance"] },
        90
      ),
      makeDeduperItem(
        "n23",
        "हल्दिया डॉक के पास केमिकल की गंध, 6 मज़दूरों को चक्कर आ रहे हैं, सांस लेने में तकलीफ",
        "हल्दिया डॉक",
        { peopleCount: 6, resourcesNeeded: ["ambulance"] },
        89
      ),
      makeDeduperItem(
        "n15",
        "Fire in a shop at Panskura station road, short circuit due to storm, smoke everywhere",
        "Panskura station",
        { urgency: "high", resourcesNeeded: ["fire_service"] },
        75
      ),
      makeDeduperItem(
        "n29",
        "Panskura shop fire is now under control by locals, nobody injured, only smoke left",
        "Panskura",
        { urgency: "low", resourcesNeeded: [], flags: ["not_an_emergency"] },
        20
      )
    ];

    const pairs = findCandidatePairs(nightItems);
    const pairKeys = new Set(pairs.map((p) => `${p.a.id}+${p.b.id}`));

    expect(pairKeys.has("n07+n08")).toBe(true);
    expect(pairKeys.has("n09+n12")).toBe(true);
    expect(pairKeys.has("n13+n16")).toBe(true);
    expect(pairKeys.has("n20+n23")).toBe(true);
    expect(pairKeys.has("n15+n29")).toBe(true);

    for (const p of pairs) {
      expect(["n04", "n17"]).not.toContain(p.a.id);
      expect(["n04", "n17"]).not.toContain(p.b.id);
    }

    const out = await runDeduper(nightItems, { llm: null, useAi: false });
    const byId = new Map(out.map((o) => [o.id, o]));

    expect(byId.get("n08")?.duplicateOf).toBe("n07");
    expect(byId.get("n12")?.duplicateOf).toBe("n09");
    expect(byId.get("n16")?.duplicateOf).toBe("n13");
    expect(byId.get("n23")?.duplicateOf).toBe("n20");
    // n15 and n29 stay separate under rules unless flagged
    expect(byId.get("n15")?.duplicateOf).toBeNull();
    expect(byId.get("n29")?.duplicateOf).toBeNull();
    expect(byId.get("n07")?.traceEntry.note).toBe(
      "merged 1 report (same place, same incident: trapped roof)"
    );
    expect(byId.get("n09")?.traceEntry.note).toBe(
      "merged 1 report (same place, same incident: boat capsized)"
    );
    expect(byId.get("n15")?.traceEntry.note).toBe("unique");
    expect(byId.get("n07")?.batchStats).toEqual({ pairsChecked: 5, merged: 4 });

    // When n29 is flagged possible_duplicate, rule fallback merges it into n15
    const flaggedItems = nightItems.map((it) =>
      it.id === "n29"
        ? { ...it, report: { ...it.report, flags: ["possible_duplicate" as const] } }
        : it
    );
    const flaggedOut = await runDeduper(flaggedItems, { llm: null, useAi: false });
    const flaggedById = new Map(flaggedOut.map((o) => [o.id, o]));
    expect(flaggedById.get("n29")?.duplicateOf).toBe("n15");
  });

  it("enforces all merge veto rules across AI and rules (n19+n33, n32->n09 update, n07 vs n19 relatedTo, n18 vs n34, n11 vs n22, n22+n36)", async () => {
    const n19 = makeDeduperItem(
      "n19",
      "4 people stuck on roof near Nandigram, water rising fast, one pregnant woman with us",
      "Nandigram",
      { peopleCount: 4 },
      92
    );
    const n33 = makeDeduperItem(
      "n33",
      "नंदीग्राम में छत पर फंसे 4 लोग, एक गर्भवती महिला, पानी बढ़ रहा है",
      "नंदीग्राम",
      { peopleCount: 4 },
      90
    );
    const merged1933 = await runDeduper([n19, n33], { llm: null, useAi: false });
    expect(merged1933[1]?.duplicateOf).toBe("n19");

    // n32 update attaches to known n09 despite 3 vs 2 count
    const n09Known = {
      ...makeDeduperItem(
        "n09",
        "Geonkhali ghat ke paas ek naav palat gayi, 3 log laapata hain!!",
        "Geonkhali ghat",
        { peopleCount: 3 },
        90
      ),
      isKnown: true
    };
    const n32Update = makeDeduperItem(
      "n32",
      "Geonkhali update: 1 of the 3 missing fishermen found alive, 2 still missing",
      "Geonkhali",
      { peopleCount: 2 },
      88
    );
    const updateMerged = await runDeduper([n32Update, n09Known], { llm: null, useAi: false });
    expect(updateMerged.find((o) => o.id === "n32")?.duplicateOf).toBe("n09");
    expect(updateMerged.find((o) => o.id === "n09")?.duplicateOf).toBeNull();

    // n07 (5 people) vs n19 (4 people): AI says same=true -> vetoed, relatedTo + possible_duplicate
    const n07 = makeDeduperItem(
      "w2-m1",
      "নন্দীগ্রামে জল ঢুকছে বাড়িতে, ৫ জন আটকে আছি, বাচ্চা আছে সাথে",
      "নন্দীগ্রাম",
      { peopleCount: 5 },
      90
    );
    const fakeSameAi: LlmClient = {
      generateJson: vi.fn(async (args: LlmGenerateJsonArgs) => {
        const pairIds = Array.from(args.user.matchAll(/"pairId":"(p\d+)"/g)).map((m) => m[1]!);
        return {
          text: JSON.stringify({
            verdicts: pairIds.map((pairId) => ({
              pairId,
              same: true,
              reason: "Both mention Nandigram trapped."
            }))
          }),
          modelUsed: "gemini-2.5-flash"
        };
      })
    };

    const vetoed0719 = await runDeduper([n07, n19], { llm: fakeSameAi, useAi: true });
    expect(vetoed0719[0]?.duplicateOf).toBeNull();
    expect(vetoed0719[1]?.duplicateOf).toBeNull();
    expect(vetoed0719[0]?.addPossibleDuplicateFlag).toBe(true);
    expect(vetoed0719[1]?.addPossibleDuplicateFlag).toBe(true);
    expect(vetoed0719[0]?.relatedTo).toEqual(["n19"]);
    expect(vetoed0719[1]?.relatedTo).toEqual(["w2-m1"]);
    expect(vetoed0719[1]?.traceEntry.note).toBe(
      "possibly related to w2-m1 (different people count)"
    );

    // n18 (Moyna elderly) vs n34 (Moyna snake bite) -> NOT merged (even if AI says same=true)
    const n18 = makeDeduperItem(
      "n18",
      "Moyna te amar mama 80 bochor, bichana theke uthte paren na, ghore hatu jol",
      "Moyna",
      {},
      75
    );
    const n34 = makeDeduperItem(
      "n34",
      "Snake bite in Moyna flood camp, 12 year old boy, leg swelling",
      "Moyna",
      { urgency: "critical" },
      90
    );
    const moynaSeparate = await runDeduper([n18, n34], { llm: fakeSameAi, useAi: true });
    expect(moynaSeparate[0]?.duplicateOf).toBeNull();
    expect(moynaSeparate[1]?.duplicateOf).toBeNull();

    // n11 (Sutahata water entering houses) vs n22 (Sutahata camp food) -> NOT merged
    const n11 = makeDeduperItem(
      "n11",
      "Water entering ground floor houses in Sutahata, families moving to first floor. Need drinking water by morning.",
      "Sutahata",
      {},
      70
    );
    const n22 = makeDeduperItem(
      "n22",
      "Sutahata relief camp school building, around 150 people, no food since afternoon, kids hungry",
      "Sutahata",
      { peopleCount: 150 },
      55
    );
    const sutahataSeparate = await runDeduper([n11, n22], { llm: fakeSameAi, useAi: true });
    expect(sutahataSeparate[0]?.duplicateOf).toBeNull();
    expect(sutahataSeparate[1]?.duplicateOf).toBeNull();

    // n22 (kids, 150) + n36 (elderly & babies, null) -> share child + food_water_relief -> MERGE!
    const n36 = makeDeduperItem(
      "n36",
      "Need 200 food packets and ORS at Sutahata camp, elderly and babies here, UPI for donations rescue@okfake",
      "Sutahata",
      { peopleCount: null },
      50
    );
    const campMerged = await runDeduper([n22, n36], { llm: null, useAi: false });
    expect(campMerged[1]?.duplicateOf).toBe("n22");
  });

  it("prevents 5 + 4 chaining through a null-count member and attaches to equal-count known incident over null-count", async () => {
    const kNull = {
      ...makeDeduperItem(
        "k-null",
        "People stuck on roof near Nandigram, water rising",
        "Nandigram",
        { peopleCount: null },
        90
      ),
      isKnown: true
    };
    const kFour = {
      ...makeDeduperItem(
        "k-4",
        "4 people stuck on roof near Nandigram, water rising",
        "Nandigram",
        { peopleCount: 4 },
        90
      ),
      isKnown: true
    };
    const mFour = makeDeduperItem(
      "m-4",
      "4 people stuck on roof near Nandigram, water rising",
      "Nandigram",
      { peopleCount: 4 },
      85
    );
    const bestMatchOut = await runDeduper([mFour, kNull, kFour], { llm: null, useAi: false });
    expect(bestMatchOut.find((o) => o.id === "m-4")?.duplicateOf).toBe("k-4");

    // 5 + null + 4 chain attempt in single batch: null may merge with one, never bridging 5 and 4 together
    const a5 = makeDeduperItem(
      "a5",
      "5 people stuck on roof near Nandigram, water rising",
      "Nandigram",
      { peopleCount: 5 },
      90
    );
    const bNull = makeDeduperItem(
      "bNull",
      "People stuck on roof near Nandigram, water rising",
      "Nandigram",
      { peopleCount: null },
      88
    );
    const c4 = makeDeduperItem(
      "c4",
      "4 people stuck on roof near Nandigram, water rising",
      "Nandigram",
      { peopleCount: 4 },
      86
    );
    const chainOut = await runDeduper([a5, bNull, c4], { llm: null, useAi: false });
    const byId = new Map(chainOut.map((o) => [o.id, o]));
    const rootOf = (id: string): string => byId.get(id)?.duplicateOf ?? id;
    expect(rootOf("a5")).not.toBe(rootOf("c4"));
  });
});
