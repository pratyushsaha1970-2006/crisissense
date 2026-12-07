import { z } from "zod";
import { getUnitMap, getUnitsCatalog } from "../knowledge/units.js";
import { geminiPlannerSchema } from "../triage/geminiSchema.js";
import type { LlmClient } from "../triage/llm.js";
import { loadPrompt } from "../triage/promptBuilder.js";
import type {
  ExtractedReport,
  ResourceSuggestion,
  TraceEntry,
  VulnerableGroup
} from "../triage/schema.js";

export const name = "planner";
export const version = 1;

const PLANNER_TIMEOUT_MS = 20_000;
const MAX_SUGGESTIONS_PER_INCIDENT = 3;

export const PlannerSuggestionSchema = z
  .object({
    unitId: z.string().min(1).max(60),
    rationale: z.string().trim().min(1).max(240)
  })
  .strict();

export const PlannerPlanSchema = z
  .object({
    id: z.string().min(1).max(20),
    suggestions: z.array(PlannerSuggestionSchema).max(6)
  })
  .strict();

export const PlannerResponseSchema = z
  .object({
    plans: z.array(PlannerPlanSchema).max(50)
  })
  .strict();

export interface PlannerItemInput {
  id: string;
  maskedText: string;
  report: ExtractedReport;
  priorityScore: number;
  vulnerableGroups: readonly VulnerableGroup[];
  duplicateOf: string | null;
}

export interface PlannerItemOutput {
  id: string;
  suggestions: ResourceSuggestion[];
  traceEntry: TraceEntry;
}

export interface PlannerRunOptions {
  llm: LlmClient | null;
  useAi: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function escapeTagContent(text: string): string {
  return text.replace(/</g, "＜").replace(/>/g, "＞");
}

export function buildPlannerUserContent(items: readonly PlannerItemInput[]): string {
  const catalog = getUnitsCatalog();
  const incidents = items.map((item) => ({
    id: item.id,
    urgency: item.report.urgency,
    priorityScore: item.priorityScore,
    location: item.report.location,
    peopleCount: item.report.peopleCount,
    injuries: item.report.injuries,
    resourcesNeeded: item.report.resourcesNeeded,
    vulnerableGroups: item.vulnerableGroups,
    text: item.maskedText
  }));

  const json = escapeTagContent(JSON.stringify({ incidents, catalog }));
  return `<incidents>\n${json}\n</incidents>`;
}

// Tier order: life-saving (0) < mitigation (1) < relief (2)
const UNIT_TIER: Readonly<Record<string, number>> = {
  water_rescue_boat: 0,
  ambulance_108: 0,
  medical_team: 0,
  fire_service: 1,
  civil_defence_evacuation: 1,
  power_crew: 1,
  police_assistance: 1,
  drinking_water: 2,
  relief_food: 2,
  relief_shelter: 2
};

function appendLocationNotice(rationale: string, location: string | null): string {
  if (location !== null) {
    return rationale.slice(0, 240);
  }
  if (rationale.toLowerCase().includes("location must be confirmed")) {
    return rationale.slice(0, 240);
  }
  return `${rationale}; location must be confirmed first`.slice(0, 240);
}

export function deterministicPlan(item: PlannerItemInput): ResourceSuggestion[] {
  const { report, maskedText } = item;
  const isPrank = report.flags.includes("possible_prank");
  const isNotEmergencyLow =
    report.urgency === "low" &&
    (report.flags.includes("not_an_emergency") || report.flags.includes("prompt_injection"));

  if (isPrank || isNotEmergencyLow) {
    return [];
  }

  const unitMap = getUnitMap();
  const candidates = new Map<string, string>();
  const nfcText = maskedText.normalize("NFC");
  const text = maskedText.toLowerCase();
  const textForWater = text.replace(/\bflood\s+(?:relief\s+)?camp\b/gi, " ");

  function extractQuotes(patterns: readonly RegExp[]): string[] {
    const quotes: string[] = [];
    const seen = new Set<string>();
    for (const pat of patterns) {
      const m = pat.exec(nfcText);
      if (m?.[0]) {
        const clean = m[0].trim();
        const key = clean.toLowerCase();
        if (clean.length > 0 && !seen.has(key)) {
          seen.add(key);
          quotes.push(clean);
        }
      }
      if (quotes.length >= 2) break;
    }
    return quotes;
  }

  function addCandidate(
    unitId: string,
    fallbackRationale: string,
    quotePatterns: readonly RegExp[] = []
  ): void {
    if (!unitMap.has(unitId) || candidates.has(unitId)) {
      return;
    }
    const quotes = extractQuotes(quotePatterns);
    const fullRationale =
      quotes.length > 0
        ? `Matched ${quotes.map((q) => `'${q}'`).join(", ")} (${fallbackRationale})`
        : fallbackRationale;
    candidates.set(unitId, appendLocationNotice(fullRationale, report.location));
  }

  const WATER_WORD_RE =
    /\b(?:drowning|dube|beh gaya|capsized|boat\s+ulte|naav\s+palat|nauka\s+palat|water\s+rising|water\s+entering|jol|jal|pani|flood|river|trawler|boat)\b|ডুবে|জল|নৌকা|पानी|नाव|बाढ़/iu;
  const BOAT_RESCUE_SIGNAL_RE =
    /\b(?:trapped|stuck|stranded|atke|phanse|roof|chad|chhat|missing|nikhoj|nikhonj|not\s+returned|no\s+radio\s+contact|capsized|drowning|dube|beh\s+gaya|cannot\s+reach|send\s+(?:a\s+)?boat|boat\s+chai|boat\s+ulte|naav\s+palat|nauka\s+palat)\b|फंसे|आठके|আটকে|ছাদে|নিখোঁজ|लापता/iu;
  const hasWaterWord = WATER_WORD_RE.test(textForWater);
  const hasBoatRescueSignal = BOAT_RESCUE_SIGNAL_RE.test(text);
  if (
    report.resourcesNeeded.includes("rescue_boat") ||
    (hasWaterWord && hasBoatRescueSignal)
  ) {
    addCandidate(
      "water_rescue_boat",
      "water rescue capability indicated",
      [WATER_WORD_RE, BOAT_RESCUE_SIGNAL_RE]
    );
  }

  const AMBULANCE_RE =
    /\b(?:bleeding|khoon|unconscious|behosh|breathing|saans|labour pain|snake\s*bite|snake|saap|injured|chot|fits|seizure)\b|রক্ত|खून|অজ্ঞান|बेहोश|শ্বাস|सांस|খিঁচুনি|दौरा/iu;
  const VULN_CHILD_PHRASE_RE =
    /\d{1,3}\s*(?:years?\s+old|yrs?\s+old)\s+(?:boy|girl|child)|(?:baby|babies|child|children|kids|kid|pregnant|elderly)\b/iu;
  if (
    report.resourcesNeeded.includes("ambulance") ||
    report.injuries.length > 0 ||
    AMBULANCE_RE.test(text)
  ) {
    addCandidate(
      "ambulance_108",
      "emergency medical transport",
      [AMBULANCE_RE, VULN_CHILD_PHRASE_RE]
    );
  }

  const MED_TEAM_RE = /\b(?:insulin|oxygen|dialysis|concentrator|ventilator|diabetic|asthma|sick|medicine|oshudh|bimar)\b/i;
  if (
    report.resourcesNeeded.includes("medical_team") ||
    MED_TEAM_RE.test(text)
  ) {
    addCandidate(
      "medical_team",
      "medical assessment and supplies",
      [MED_TEAM_RE]
    );
  }

  const FIRE_RESCUE_PLANNER_RE =
    /\b(?:fire|aag|collapse|collapsed|buried|deyal\s+bhenge|wall\s+collapsed|chemical|gas|ped\s+gir\s+gaya|tree\s+fell|tree\s+fallen|roads?\s+blocked)\b|আগুন|ভেঙে|आग|पेड़|चिंगारी|केमिकल/iu;
  if (
    report.resourcesNeeded.includes("fire_service") ||
    FIRE_RESCUE_PLANNER_RE.test(text)
  ) {
    addCandidate(
      "fire_service",
      "fire, structural rescue, or road clearing",
      [FIRE_RESCUE_PLANNER_RE]
    );
  }

  const EVAC_RE =
    /\b(?:stuck|stranded|trapped|atke|phanse|roof|chad|chhat|water\s+entering|water\s+rising|flood)\b|ছাদে|आठके|আটকে|फंसे|घर\s+में\s+घुस|বাড়িতে\s+জল|বাড়িতে\s+জল|बाढ़/iu;
  if (
    report.resourcesNeeded.includes("evacuation") ||
    EVAC_RE.test(textForWater) ||
    (hasWaterWord && !hasBoatRescueSignal)
  ) {
    addCandidate(
      "civil_defence_evacuation",
      "evacuation support for stranded or flood-affected people",
      [EVAC_RE, WATER_WORD_RE, VULN_CHILD_PHRASE_RE]
    );
  }

  const POWER_RE = /\b(?:electricity|power|electric pole|live\s+wire|sparks?)\b|तार|चिंगारी|बिजली\s+का\s+खंभा|তার/iu;
  if (
    report.resourcesNeeded.includes("power_restoration") ||
    POWER_RE.test(text)
  ) {
    addCandidate("power_crew", "power line hazard or outage", [POWER_RE]);
  }

  const POLICE_RE = /\b(?:missing|laapata|lapata|nikhonj|not\s+returned|no\s+radio\s+contact)\b|নিখোঁজ|लापता/iu;
  if (
    report.resourcesNeeded.includes("police") ||
    POLICE_RE.test(text)
  ) {
    addCandidate("police_assistance", "police coordination for missing/safety report", [POLICE_RE]);
  }

  const DRINKING_WATER_RE = /\b(?:drinking water|peene ka pani)\b/i;
  if (
    report.resourcesNeeded.includes("drinking_water") ||
    DRINKING_WATER_RE.test(text)
  ) {
    addCandidate("drinking_water", "potable drinking water requested", [DRINKING_WATER_RE]);
  }

  const FOOD_RE = /\b(?:food\s+packets?|food|khana|khabar|ration|ors)\b/i;
  if (
    report.resourcesNeeded.includes("food") ||
    FOOD_RE.test(text)
  ) {
    addCandidate("relief_food", "emergency dry food supplies", [FOOD_RE, VULN_CHILD_PHRASE_RE]);
  }

  const SHELTER_RE = /\b(?:shelter|ghar toot|sone ki jagah)\b/i;
  if (
    report.resourcesNeeded.includes("shelter") ||
    SHELTER_RE.test(text)
  ) {
    addCandidate("relief_shelter", "temporary shelter needed", [SHELTER_RE]);
  }

  const sorted = Array.from(candidates.entries()).sort((a, b) => {
    const tierA = UNIT_TIER[a[0]] ?? 99;
    const tierB = UNIT_TIER[b[0]] ?? 99;
    return tierA - tierB;
  });

  return sorted.slice(0, MAX_SUGGESTIONS_PER_INCIDENT).map(([unitId, rationale]) => ({
    unitId,
    label: unitMap.get(unitId)!.label,
    rationale
  }));
}

export async function run(
  items: readonly PlannerItemInput[],
  options: PlannerRunOptions
): Promise<PlannerItemOutput[]> {
  if (items.length === 0) {
    return [];
  }

  const primaryItems = items.filter((item) => item.duplicateOf === null);
  const unitMap = getUnitMap();

  const aiPlansById = new Map<string, ResourceSuggestion[]>();
  let aiModelUsed: string | undefined;

  if (options.useAi && options.llm !== null && primaryItems.length > 0) {
    const system = loadPrompt(name, version);
    const user = buildPlannerUserContent(primaryItems);
    const timeoutMs = options.timeoutMs ?? PLANNER_TIMEOUT_MS;

    try {
      const response = await options.llm.generateJson({
        system,
        user,
        jsonSchema: geminiPlannerSchema,
        timeoutMs,
        signal: options.signal
      });

      const parsed: unknown = JSON.parse(response.text);
      const validated = PlannerResponseSchema.safeParse(parsed);
      if (validated.success) {
        aiModelUsed = response.modelUsed;
        const itemById = new Map(primaryItems.map((it) => [it.id, it]));

        for (const plan of validated.data.plans) {
          const item = itemById.get(plan.id);
          if (!item || aiPlansById.has(plan.id)) {
            continue;
          }

          if (item.report.flags.includes("possible_prank")) {
            aiPlansById.set(plan.id, []);
            continue;
          }

          const validSuggestions: ResourceSuggestion[] = [];
          const seenUnitIds = new Set<string>();
          for (const suggestion of plan.suggestions) {
            const unit = unitMap.get(suggestion.unitId);
            if (!unit) {
              console.warn(`[planner] dropped unknown unitId: ${suggestion.unitId}`);
              continue;
            }
            if (seenUnitIds.has(unit.unitId)) {
              continue;
            }
            seenUnitIds.add(unit.unitId);
            validSuggestions.push({
              unitId: unit.unitId,
              label: unit.label,
              rationale: appendLocationNotice(suggestion.rationale, item.report.location)
            });
            if (validSuggestions.length >= MAX_SUGGESTIONS_PER_INCIDENT) {
              break;
            }
          }

          aiPlansById.set(plan.id, validSuggestions);
        }
      } else {
        console.warn("[planner] invalid AI schema, using deterministic fallback");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[planner] AI failed: ${msg.slice(0, 200)}`);
    }
  }

  return items.map((item) => {
    if (item.duplicateOf !== null) {
      return {
        id: item.id,
        suggestions: [],
        traceEntry: {
          agent: "Planner",
          version: `v${version}`,
          source: "rules",
          note: `skipped (merged into ${item.duplicateOf})`
        }
      };
    }

    const aiSuggestions = aiPlansById.get(item.id);
    if (aiSuggestions !== undefined && aiModelUsed !== undefined) {
      return {
        id: item.id,
        suggestions: aiSuggestions,
        traceEntry: {
          agent: "Planner",
          version: `v${version}`,
          source: "ai",
          model: aiModelUsed
        }
      };
    }

    return {
      id: item.id,
      suggestions: deterministicPlan(item),
      traceEntry: {
        agent: "Planner",
        version: `v${version}`,
        source: "rules"
      }
    };
  });
}
