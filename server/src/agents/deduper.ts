import { z } from "zod";
import { geminiDeduperSchema } from "../triage/geminiSchema.js";
import type { LlmClient } from "../triage/llm.js";
import { loadPrompt } from "../triage/promptBuilder.js";
import type { ExtractedReport, TraceEntry } from "../triage/schema.js";

export const name = "deduper";
export const version = 1;

const DEDUPER_TIMEOUT_MS = 20_000;

export const DeduperVerdictSchema = z
  .object({
    pairId: z.string().min(1).max(30),
    same: z.boolean(),
    reason: z.string().trim().min(1).max(240)
  })
  .strict();

export const DeduperResponseSchema = z
  .object({
    verdicts: z.array(DeduperVerdictSchema).max(100)
  })
  .strict();

export interface DeduperItemInput {
  id: string;
  maskedText: string;
  report: ExtractedReport;
  place: { key: string; name: string } | null;
  priorityScore: number;
}

export interface DeduperCandidatePair {
  pairId: string;
  a: DeduperItemInput;
  b: DeduperItemInput;
  samePlaceKey: boolean;
  jaccard: number;
  hasDuplicateFlag: boolean;
}

export interface DeduperItemOutput {
  id: string;
  duplicateOf: string | null;
  duplicates: string[];
  mergeReason: string | null;
  traceEntry: TraceEntry;
}

export interface DeduperRunOptions {
  llm: LlmClient | null;
  useAi: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const HAZARD_BUCKETS: ReadonlyArray<{ token: string; pattern: RegExp }> = [
  {
    token: "flood_water",
    pattern: /\b(?:water|flood|jol|jal|pani|dube|drowning)\b|জল|বাঁধ|पानी|बाढ़/iu
  },
  {
    token: "trapped_roof",
    pattern: /\b(?:trapped|stuck|stranded|atke|roof|chad|chhat|terrace)\b|ছাদে|আটকে|आठके|छत/iu
  },
  {
    token: "fire",
    pattern: /\b(?:fire|aag|smoke|burn)\b|আগুন|आग/iu
  },
  {
    token: "medical_bleeding",
    pattern: /\b(?:bleeding|khoon|injured|chot|unconscious|behosh|breathing|saans|labour|snake|saap|insulin|oxygen|diabetic)\b|খুন|खून|রক্ত|অজ্ঞান|শ্বাস/iu
  },
  {
    token: "collapse",
    pattern: /\b(?:collapse|collapsed|buried|mud\s*slide|gir\s+gaya)\b|ভেঙে|गिर/iu
  },
  {
    token: "food_water_relief",
    pattern: /\b(?:food|khana|khabar|drinking\s+water|shelter)\b/i
  },
  {
    token: "power",
    pattern: /\b(?:electricity|power|electric\s+pole)\b/i
  },
  {
    token: "boat_capsized",
    pattern: /\b(?:capsized|ulte\s+geche|boat)\b/i
  }
];

function extractSituationTokens(item: DeduperItemInput): Set<string> {
  const combined = `${item.maskedText} ${item.report.injuries.join(" ")} ${item.report.resourcesNeeded.join(" ")}`;
  const tokens = new Set<string>();
  for (const bucket of HAZARD_BUCKETS) {
    if (bucket.pattern.test(combined)) {
      tokens.add(bucket.token);
    }
  }
  return tokens;
}

export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeLoc(loc: string): string {
  return loc.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function findCandidatePairs(items: readonly DeduperItemInput[]): DeduperCandidatePair[] {
  const tokensById = new Map<string, Set<string>>();
  for (const item of items) {
    tokensById.set(item.id, extractSituationTokens(item));
  }

  const pairs: DeduperCandidatePair[] = [];
  let pairCounter = 0;

  for (let i = 0; i < items.length; i++) {
    const a = items[i]!;
    if (a.report.location === null) continue;
    const normLocA = normalizeLoc(a.report.location);

    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!;
      if (b.report.location === null) continue;
      const normLocB = normalizeLoc(b.report.location);

      const samePlaceKey =
        a.place !== null && b.place !== null && a.place.key === b.place.key;
      const locContains = normLocA.includes(normLocB) || normLocB.includes(normLocA);
      if (!samePlaceKey && !locContains) {
        continue;
      }

      const jaccard = jaccardSimilarity(tokensById.get(a.id)!, tokensById.get(b.id)!);
      const hasDuplicateFlag =
        a.report.flags.includes("possible_duplicate") ||
        b.report.flags.includes("possible_duplicate");

      if (jaccard >= 0.3 || hasDuplicateFlag) {
        pairCounter += 1;
        pairs.push({
          pairId: `p${pairCounter}`,
          a,
          b,
          samePlaceKey,
          jaccard,
          hasDuplicateFlag
        });
      }
    }
  }

  return pairs;
}

function escapeTagContent(text: string): string {
  return text.replace(/</g, "＜").replace(/>/g, "＞");
}

export function buildDeduperUserContent(pairs: readonly DeduperCandidatePair[]): string {
  const payload = pairs.map((p) => ({
    pairId: p.pairId,
    a: {
      id: p.a.id,
      text: p.a.maskedText,
      location: p.a.report.location,
      peopleCount: p.a.report.peopleCount,
      injuries: p.a.report.injuries,
      urgency: p.a.report.urgency
    },
    b: {
      id: p.b.id,
      text: p.b.maskedText,
      location: p.b.report.location,
      peopleCount: p.b.report.peopleCount,
      injuries: p.b.report.injuries,
      urgency: p.b.report.urgency
    }
  }));

  const json = escapeTagContent(JSON.stringify(payload));
  return `<pairs>\n${json}\n</pairs>`;
}

class UnionFind {
  private readonly parent = new Map<string, string>();

  constructor(ids: readonly string[]) {
    for (const id of ids) {
      this.parent.set(id, id);
    }
  }

  find(id: string): string {
    let curr = id;
    while (this.parent.get(curr) !== curr) {
      const next = this.parent.get(curr)!;
      curr = next;
    }
    let root = curr;
    curr = id;
    while (curr !== root) {
      const next = this.parent.get(curr)!;
      this.parent.set(curr, root);
      curr = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent.set(rb, ra);
    }
  }
}

export async function run(
  items: readonly DeduperItemInput[],
  options: DeduperRunOptions
): Promise<DeduperItemOutput[]> {
  if (items.length === 0) {
    return [];
  }

  const candidatePairs = findCandidatePairs(items);
  if (candidatePairs.length === 0) {
    return items.map((item) => ({
      id: item.id,
      duplicateOf: null,
      duplicates: [],
      mergeReason: null,
      traceEntry: {
        agent: "Deduper",
        version: `v${version}`,
        source: "rules",
        note: "no candidate pairs"
      }
    }));
  }

  let usedAi = false;
  let aiModelUsed: string | undefined;
  const aiVerdictsByPair = new Map<string, { same: boolean; reason: string }>();

  if (options.useAi && options.llm !== null) {
    const system = loadPrompt(name, version);
    const user = buildDeduperUserContent(candidatePairs);
    const timeoutMs = options.timeoutMs ?? DEDUPER_TIMEOUT_MS;

    try {
      const response = await options.llm.generateJson({
        system,
        user,
        jsonSchema: geminiDeduperSchema,
        timeoutMs,
        signal: options.signal
      });

      const parsed: unknown = JSON.parse(response.text);
      const validated = DeduperResponseSchema.safeParse(parsed);
      if (validated.success) {
        usedAi = true;
        aiModelUsed = response.modelUsed;
        for (const verdict of validated.data.verdicts) {
          aiVerdictsByPair.set(verdict.pairId, {
            same: verdict.same,
            reason: verdict.reason
          });
        }
      } else {
        console.warn("[deduper] invalid AI schema, using deterministic fallback");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[deduper] AI failed: ${msg.slice(0, 200)}`);
    }
  }

  const uf = new UnionFind(items.map((i) => i.id));
  const mergeReasonsById = new Map<string, string>();

  for (const pair of candidatePairs) {
    let shouldMerge = false;
    let reason = "";

    if (usedAi) {
      const verdict = aiVerdictsByPair.get(pair.pairId);
      if (verdict?.same) {
        shouldMerge = true;
        reason = verdict.reason;
      }
    } else {
      // Deterministic fallback: same place.key AND (possible_duplicate flag or Jaccard >= 0.5)
      if (pair.samePlaceKey && (pair.hasDuplicateFlag || pair.jaccard >= 0.5)) {
        shouldMerge = true;
        const placeLabel = pair.a.place?.name ?? pair.a.report.location ?? "same place";
        reason = `same place: ${placeLabel}`;
      }
    }

    if (shouldMerge) {
      uf.union(pair.a.id, pair.b.id);
      if (!mergeReasonsById.has(pair.a.id)) mergeReasonsById.set(pair.a.id, reason);
      if (!mergeReasonsById.has(pair.b.id)) mergeReasonsById.set(pair.b.id, reason);
    }
  }

  const groups = new Map<string, DeduperItemInput[]>();
  for (const item of items) {
    const root = uf.find(item.id);
    const list = groups.get(root) ?? [];
    list.push(item);
    groups.set(root, list);
  }

  const outputById = new Map<string, DeduperItemOutput>();

  for (const groupMembers of groups.values()) {
    if (groupMembers.length === 1) {
      const single = groupMembers[0]!;
      outputById.set(single.id, {
        id: single.id,
        duplicateOf: null,
        duplicates: [],
        mergeReason: null,
        traceEntry: usedAi
          ? {
              agent: "Deduper",
              version: `v${version}`,
              source: "ai",
              model: aiModelUsed,
              note: "unique"
            }
          : {
              agent: "Deduper",
              version: `v${version}`,
              source: "rules",
              note: "unique"
            }
      });
      continue;
    }

    // Highest priorityScore becomes primary (tie-break by earlier input order).
    let primary = groupMembers[0]!;
    for (const candidate of groupMembers) {
      if (candidate.priorityScore > primary.priorityScore) {
        primary = candidate;
      }
    }

    const otherIds = groupMembers.filter((m) => m.id !== primary.id).map((m) => m.id);
    const groupReason =
      mergeReasonsById.get(primary.id) ??
      mergeReasonsById.get(otherIds[0]!) ??
      `same place: ${primary.place?.name ?? primary.report.location ?? "incident"}`;
    const placeName = primary.place?.name ?? primary.report.location ?? "same place";

    outputById.set(primary.id, {
      id: primary.id,
      duplicateOf: null,
      duplicates: otherIds,
      mergeReason: groupReason,
      traceEntry: usedAi
        ? {
            agent: "Deduper",
            version: `v${version}`,
            source: "ai",
            model: aiModelUsed,
            note: `merged with ${otherIds.join(", ")} (same place: ${placeName})`
          }
        : {
            agent: "Deduper",
            version: `v${version}`,
            source: "rules",
            note: `merged with ${otherIds.join(", ")} (same place: ${placeName})`
          }
    });

    for (const member of groupMembers) {
      if (member.id === primary.id) continue;
      outputById.set(member.id, {
        id: member.id,
        duplicateOf: primary.id,
        duplicates: [],
        mergeReason: groupReason,
        traceEntry: usedAi
          ? {
              agent: "Deduper",
              version: `v${version}`,
              source: "ai",
              model: aiModelUsed,
              note: `merged into ${primary.id} (same place: ${placeName})`
            }
          : {
              agent: "Deduper",
              version: `v${version}`,
              source: "rules",
              note: `merged into ${primary.id} (same place: ${placeName})`
            }
      });
    }
  }

  return items.map((item) => outputById.get(item.id)!);
}
