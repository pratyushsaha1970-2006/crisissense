import { z } from "zod";
import { detectVulnerableGroups } from "../security/vulnerability.js";
import { geminiDeduperSchema } from "../triage/geminiSchema.js";
import type { LlmClient } from "../triage/llm.js";
import { buildUserContent, loadPrompt } from "../triage/promptBuilder.js";
import type { ExtractedReport, TraceEntry, VulnerableGroup } from "../triage/schema.js";

export const name = "deduper";
export const version = 2;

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
  vulnerableGroups?: readonly VulnerableGroup[];
  isKnown?: boolean;
}

export interface DeduperCandidatePair {
  pairId: string;
  a: DeduperItemInput;
  b: DeduperItemInput;
  samePlaceKey: boolean;
  jaccard: number;
  sharedHazardToken: boolean;
  equalPeopleCount: boolean;
  sharedResource: boolean;
  hasDuplicateFlag: boolean;
}

export interface DeduperBatchStats {
  pairsChecked: number;
  merged: number;
}

export interface DeduperItemOutput {
  id: string;
  duplicateOf: string | null;
  duplicates: string[];
  mergeReason: string | null;
  relatedTo: string[];
  relatedReason: string | null;
  addPossibleDuplicateFlag: boolean;
  batchStats: DeduperBatchStats;
  traceEntry: TraceEntry;
}

export interface DeduperRunOptions {
  llm: LlmClient | null;
  useAi: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

// Ordered strictly by incident specificity for deterministic primaryType selection.
const HAZARD_BUCKETS: ReadonlyArray<{ token: string; pattern: RegExp }> = [
  {
    token: "boat_capsized",
    pattern:
      /\b(?:capsized|ulte\s+geche|ulte|naav\s+palat|nauka\s+palat|boat\s+palat|palat\s+gayi|boat\s+sunk|boat\s+sinking)\b|নৌকা\s*(?:ডুব|উল্টে)|नाव\s*पलट/iu
  },
  {
    token: "missing",
    pattern: /\b(?:missing|laapata|lapata|nikhoj|nikhonj|washed\s+away)\b|নিখোঁজ|लापता/iu
  },
  {
    token: "collapse",
    pattern:
      /\b(?:collapse|collapsed|buried|mud\s*slide|gir\s+gaya|bhenge|chapa|deyal|dhose|malba)\b|ভেঙে|गिर|ढह|मलबा|দেয়াল|চাপা/iu
  },
  {
    token: "fire",
    pattern: /\b(?:fire|aag|smoke|burn)\b|আগুন|आग/iu
  },
  {
    token: "chemical",
    pattern:
      /\b(?:chemical|gas|leak|smell|fumes|dizzy|chakkar)\b|केमिकल|गैस|गंध|चक्कर|গ্যাস/iu
  },
  {
    token: "trapped_roof",
    pattern:
      /\b(?:trapped|stuck|stranded|atke|phanse|roof|chad|chhat|terrace)\b|ছাদে|আটকে|आठके|अटके|फंसे|छत/iu
  },
  {
    token: "medical_bleeding",
    pattern:
      /\b(?:bleeding|khoon|rokto|injured|chot|unconscious|behosh|breathing|saans|labour|snake|saap|insulin|oxygen|diabetic|fits|fever)\b|খুন|खून|রক্ত|অজ্ঞান|শ্বাস/iu
  },
  {
    token: "power",
    pattern: /\b(?:electricity|power|electric\s+pole)\b/i
  },
  {
    token: "flood_water",
    pattern: /\b(?:water|flood|jol|jal|pani|dube|drowning)\b|জল|বাঁধ|पानी|बाढ़/iu
  },
  {
    token: "food_water_relief",
    pattern: /\b(?:food|khana|khabar|drinking\s+water|shelter)\b/i
  }
];

const UPDATE_MARKER_RE = /\b(?:update|found|rescued|still\s+missing|ab|ekhon)\b|অবশেষে|अपडेट/iu;
const PERSON_DEMOGRAPHIC_GROUPS = new Set<VulnerableGroup>(["elderly", "child", "pregnant"]);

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

export function getPrimaryType(item: DeduperItemInput): string | null {
  const tokens = extractSituationTokens(item);
  for (const bucket of HAZARD_BUCKETS) {
    if (tokens.has(bucket.token)) {
      return bucket.token;
    }
  }
  return null;
}

function formatIncidentTypeLabel(typeToken: string | null): string {
  return typeToken ? typeToken.replace(/_/g, " ") : "same incident";
}

function getMergeVetoReason(
  pair: DeduperCandidatePair,
  tokensA: ReadonlySet<string>,
  tokensB: ReadonlySet<string>
): string | null {
  // a) same place.key (null location never merges)
  if (!pair.samePlaceKey || pair.a.report.location === null || pair.b.report.location === null) {
    return "different location";
  }

  const laterItem = pair.b.isKnown && !pair.a.isKnown ? pair.a : pair.b;
  const earlierItem = laterItem === pair.b ? pair.a : pair.b;
  const laterTokens = laterItem === pair.b ? tokensB : tokensA;
  const earlierTokens = earlierItem === pair.a ? tokensA : tokensB;
  const isLaterUpdate = UPDATE_MARKER_RE.test(laterItem.maskedText);

  // b) same incident type (primaryType; updates may match a hazard token already present in the parent report)
  const typeA = getPrimaryType(pair.a);
  const typeB = getPrimaryType(pair.b);
  const laterPrimary = laterItem === pair.b ? typeB : typeA;
  const sameIncidentType =
    (typeA !== null && typeB !== null && typeA === typeB) ||
    (isLaterUpdate && laterPrimary !== null && earlierTokens.has(laterPrimary)) ||
    // Keep same-place update matching if parent & update both relate to same incident token
    (isLaterUpdate &&
      Array.from(laterTokens).some((t) => earlierTokens.has(t)));

  if (!sameIncidentType) {
    return "different incident type";
  }

  // c) compatible people count: equal, >= 1 null, or valid update
  const countA = pair.a.report.peopleCount;
  const countB = pair.b.report.peopleCount;
  if (countA !== null && countB !== null && countA !== countB && !isLaterUpdate) {
    return "different people count";
  }

  // d) no conflicting vulnerable groups pointing to different demographic people
  const groupsA = pair.a.vulnerableGroups ?? detectVulnerableGroups(pair.a.maskedText);
  const groupsB = pair.b.vulnerableGroups ?? detectVulnerableGroups(pair.b.maskedText);
  if (groupsA.length > 0 && groupsB.length > 0) {
    const hasCommon = groupsA.some((g) => groupsB.includes(g));
    if (!hasCommon) {
      const aHasPerson = groupsA.some((g) => PERSON_DEMOGRAPHIC_GROUPS.has(g));
      const bHasPerson = groupsB.some((g) => PERSON_DEMOGRAPHIC_GROUPS.has(g));
      if (aHasPerson && bHasPerson) {
        return "conflicting vulnerable groups";
      }
    }
  }

  return null;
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
    const tokensA = tokensById.get(a.id)!;

    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!;
      if (a.isKnown && b.isKnown) continue;
      if (b.report.location === null) continue;
      const normLocB = normalizeLoc(b.report.location);

      const samePlaceKey =
        a.place !== null && b.place !== null && a.place.key === b.place.key;
      const locContains = normLocA.includes(normLocB) || normLocB.includes(normLocA);
      if (!samePlaceKey && !locContains) {
        continue;
      }

      const tokensB = tokensById.get(b.id)!;
      let sharedCount = 0;
      for (const token of tokensA) {
        if (tokensB.has(token)) {
          sharedCount += 1;
        }
      }
      const sharedHazardToken = sharedCount > 0;
      const jaccard = jaccardSimilarity(tokensA, tokensB);
      const equalPeopleCount =
        a.report.peopleCount !== null && a.report.peopleCount === b.report.peopleCount;
      const sharedResource = a.report.resourcesNeeded.some(
        (res) => res !== "other" && b.report.resourcesNeeded.includes(res)
      );
      const hasDuplicateFlag =
        a.report.flags.includes("possible_duplicate") ||
        b.report.flags.includes("possible_duplicate");

      if (sharedHazardToken || equalPeopleCount || sharedResource || hasDuplicateFlag) {
        pairCounter += 1;
        pairs.push({
          pairId: `p${pairCounter}`,
          a,
          b,
          samePlaceKey,
          jaccard,
          sharedHazardToken,
          equalPeopleCount,
          sharedResource,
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

function isStatusResolutionUpdate(item: DeduperItemInput): boolean {
  if (item.report.flags.includes("not_an_emergency")) {
    return true;
  }
  return /\b(?:under\s+control|roads?\s+clear|cleared|all\s+safe)\b/i.test(item.maskedText);
}

export function buildDeduperUserContent(pairs: readonly DeduperCandidatePair[]): string {
  const payload = pairs.map((p) => ({
    pairId: p.pairId,
    a: {
      id: p.a.id,
      text: buildUserContent([{ id: p.a.id, text: p.a.maskedText }]),
      location: p.a.report.location ? escapeTagContent(p.a.report.location) : null,
      peopleCount: p.a.report.peopleCount,
      injuries: p.a.report.injuries.map(escapeTagContent),
      urgency: p.a.report.urgency
    },
    b: {
      id: p.b.id,
      text: buildUserContent([{ id: p.b.id, text: p.b.maskedText }]),
      location: p.b.report.location ? escapeTagContent(p.b.report.location) : null,
      peopleCount: p.b.report.peopleCount,
      injuries: p.b.report.injuries.map(escapeTagContent),
      urgency: p.b.report.urgency
    }
  }));

  return `<pairs>\n${JSON.stringify(payload)}\n</pairs>`;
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
    const emptyStats: DeduperBatchStats = { pairsChecked: 0, merged: 0 };
    return items.map((item) => ({
      id: item.id,
      duplicateOf: null,
      duplicates: [],
      mergeReason: null,
      relatedTo: [],
      relatedReason: null,
      addPossibleDuplicateFlag: false,
      batchStats: emptyStats,
      traceEntry: {
        agent: "Deduper",
        version: `v${version}`,
        source: "rules",
        note: "unique"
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

  const tokensById = new Map<string, Set<string>>();
  for (const item of items) {
    tokensById.set(item.id, extractSituationTokens(item));
  }

  const uf = new UnionFind(items.map((i) => i.id));
  const mergeReasonsById = new Map<string, string>();
  const relatedIdsById = new Map<string, string[]>();
  const relatedReasonById = new Map<string, string>();
  const vetoedIds = new Set<string>();
  const knownByRoot = new Map<string, string>();
  for (const item of items) {
    if (item.isKnown) {
      knownByRoot.set(item.id, item.id);
    }
  }

  function addRelatedLink(fromId: string, otherId: string, vetoReason: string): void {
    const list = relatedIdsById.get(fromId) ?? [];
    if (!list.includes(otherId)) {
      list.push(otherId);
      relatedIdsById.set(fromId, list);
    }
    if (!relatedReasonById.has(fromId)) {
      relatedReasonById.set(fromId, vetoReason);
    }
    vetoedIds.add(fromId);
  }

  // Process equal non-null peopleCount pairs before null-count pairs, then higher Jaccard,
  // so a new item attaches to the best-matching known incident or group first.
  const orderedPairs = candidatePairs
    .map((pair, originalIndex) => ({ pair, originalIndex }))
    .sort((x, y) => {
      if (x.pair.equalPeopleCount !== y.pair.equalPeopleCount) {
        return Number(y.pair.equalPeopleCount) - Number(x.pair.equalPeopleCount);
      }
      if (y.pair.jaccard !== x.pair.jaccard) {
        return y.pair.jaccard - x.pair.jaccard;
      }
      return x.originalIndex - y.originalIndex;
    })
    .map((entry) => entry.pair);

  const itemById = new Map(items.map((it) => [it.id, it]));

  function getGroupMembers(rootId: string): DeduperItemInput[] {
    const members: DeduperItemInput[] = [];
    for (const item of items) {
      if (uf.find(item.id) === rootId) {
        members.push(item);
      }
    }
    return members;
  }

  for (const pair of orderedPairs) {
    const vetoReason = getMergeVetoReason(
      pair,
      tokensById.get(pair.a.id)!,
      tokensById.get(pair.b.id)!
    );

    let shouldMerge = false;
    let reason = "";

    if (usedAi) {
      const verdict = aiVerdictsByPair.get(pair.pairId);
      if (verdict?.same) {
        if (vetoReason === null) {
          shouldMerge = true;
          reason = verdict.reason;
        } else {
          // Deterministic veto overrides AI merge: flag both and expose relatedTo for operator judgment.
          addRelatedLink(pair.a.id, pair.b.id, vetoReason);
          addRelatedLink(pair.b.id, pair.a.id, vetoReason);
        }
      }
    } else if (vetoReason === null) {
      const eitherStatusUpdate =
        isStatusResolutionUpdate(pair.a) || isStatusResolutionUpdate(pair.b);
      const laterItem = pair.b.isKnown && !pair.a.isKnown ? pair.a : pair.b;
      const isLaterUpdate = UPDATE_MARKER_RE.test(laterItem.maskedText);

      if (
        pair.hasDuplicateFlag ||
        (!eitherStatusUpdate &&
          (pair.jaccard >= 0.5 ||
            (pair.equalPeopleCount && pair.sharedHazardToken) ||
            isLaterUpdate))
      ) {
        shouldMerge = true;
        const primaryType = getPrimaryType(pair.a) ?? getPrimaryType(pair.b);
        reason = `same place, same incident: ${formatIncidentTypeLabel(primaryType)}`;
      }
    }

    if (shouldMerge) {
      const rootA = uf.find(pair.a.id);
      const rootB = uf.find(pair.b.id);
      if (rootA === rootB) {
        continue;
      }

      const knownA = knownByRoot.get(rootA);
      const knownB = knownByRoot.get(rootB);
      // Never merge two different known incidents together so a known incident is never duplicateOf another.
      if (knownA !== undefined && knownB !== undefined && knownA !== knownB) {
        continue;
      }

      // Group-wide veto check: verify EVERY pair across the merged components passes the merge veto
      // (prevents 5 + 4 chaining through a null-count member).
      const groupA = getGroupMembers(rootA);
      const groupB = getGroupMembers(rootB);
      let crossVetoReason: string | null = null;
      for (const mA of groupA) {
        for (const mB of groupB) {
          const tA = tokensById.get(mA.id)!;
          const tB = tokensById.get(mB.id)!;
          let shared = 0;
          for (const t of tA) if (tB.has(t)) shared += 1;
          const crossPair: DeduperCandidatePair = {
            pairId: `${mA.id}+${mB.id}`,
            a: mA,
            b: mB,
            samePlaceKey: mA.place !== null && mB.place !== null && mA.place.key === mB.place.key,
            jaccard: jaccardSimilarity(tA, tB),
            sharedHazardToken: shared > 0,
            equalPeopleCount:
              mA.report.peopleCount !== null && mA.report.peopleCount === mB.report.peopleCount,
            sharedResource: mA.report.resourcesNeeded.some(
              (r) => r !== "other" && mB.report.resourcesNeeded.includes(r)
            ),
            hasDuplicateFlag:
              mA.report.flags.includes("possible_duplicate") ||
              mB.report.flags.includes("possible_duplicate")
          };
          const crossVeto = getMergeVetoReason(crossPair, tA, tB);
          if (crossVeto !== null) {
            crossVetoReason = crossVeto;
            break;
          }
        }
        if (crossVetoReason !== null) break;
      }

      if (crossVetoReason !== null) {
        if (usedAi) {
          addRelatedLink(pair.a.id, pair.b.id, crossVetoReason);
          addRelatedLink(pair.b.id, pair.a.id, crossVetoReason);
        }
        continue;
      }

      void itemById;
      uf.union(pair.a.id, pair.b.id);
      const newRoot = uf.find(pair.a.id);
      const keptKnown = knownA ?? knownB;
      if (keptKnown !== undefined) {
        knownByRoot.set(newRoot, keptKnown);
      }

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

  let mergedItemsCount = 0;
  for (const groupMembers of groups.values()) {
    if (groupMembers.length > 1) {
      mergedItemsCount += groupMembers.length - 1;
    }
  }

  const batchStats: DeduperBatchStats = {
    pairsChecked: candidatePairs.length,
    merged: mergedItemsCount
  };
  const outputById = new Map<string, DeduperItemOutput>();

  function buildTraceEntry(note: string): TraceEntry {
    return usedAi
      ? {
          agent: "Deduper",
          version: `v${version}`,
          source: "ai",
          model: aiModelUsed,
          note
        }
      : {
          agent: "Deduper",
          version: `v${version}`,
          source: "rules",
          note
        };
  }

  for (const groupMembers of groups.values()) {
    if (groupMembers.length === 1) {
      const single = groupMembers[0]!;
      const relatedTo = relatedIdsById.get(single.id) ?? [];
      const relatedReason = relatedReasonById.get(single.id) ?? null;
      const note =
        relatedTo.length > 0 && relatedReason
          ? `possibly related to ${relatedTo.join(", ")} (${relatedReason})`
          : "unique";
      outputById.set(single.id, {
        id: single.id,
        duplicateOf: null,
        duplicates: [],
        mergeReason: null,
        relatedTo,
        relatedReason,
        addPossibleDuplicateFlag: vetoedIds.has(single.id),
        batchStats,
        traceEntry: buildTraceEntry(note)
      });
      continue;
    }

    // Known incidents always remain primary (never marked duplicate of a new message).
    // Among new messages, highest priorityScore becomes primary (tie-break earlier order).
    let primary = groupMembers.find((m) => m.isKnown) ?? groupMembers[0]!;
    if (!primary.isKnown) {
      for (const candidate of groupMembers) {
        if (candidate.priorityScore > primary.priorityScore) {
          primary = candidate;
        }
      }
    }

    const otherIds = groupMembers.filter((m) => m.id !== primary.id).map((m) => m.id);
    const incidentLabel = formatIncidentTypeLabel(getPrimaryType(primary));
    const groupReason =
      mergeReasonsById.get(primary.id) ??
      mergeReasonsById.get(otherIds[0]!) ??
      `same place, same incident: ${incidentLabel}`;
    const countLabel = otherIds.length === 1 ? "1 report" : `${otherIds.length} reports`;

    outputById.set(primary.id, {
      id: primary.id,
      duplicateOf: null,
      duplicates: otherIds,
      mergeReason: groupReason,
      relatedTo: relatedIdsById.get(primary.id) ?? [],
      relatedReason: relatedReasonById.get(primary.id) ?? null,
      addPossibleDuplicateFlag: vetoedIds.has(primary.id),
      batchStats,
      traceEntry: buildTraceEntry(`merged ${countLabel} (same place, same incident: ${incidentLabel})`)
    });

    for (const member of groupMembers) {
      if (member.id === primary.id) continue;
      outputById.set(member.id, {
        id: member.id,
        duplicateOf: primary.id,
        duplicates: [],
        mergeReason: groupReason,
        relatedTo: relatedIdsById.get(member.id) ?? [],
        relatedReason: relatedReasonById.get(member.id) ?? null,
        addPossibleDuplicateFlag: vetoedIds.has(member.id),
        batchStats,
        traceEntry: buildTraceEntry(`merged into ${primary.id} (same place, same incident: ${incidentLabel})`)
      });
    }
  }

  return items.map((item) => outputById.get(item.id)!);
}
