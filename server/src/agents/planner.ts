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

  function addCandidate(unitId: string, rationale: string): void {
    if (!unitMap.has(unitId) || candidates.has(unitId)) {
      return;
    }
    candidates.set(unitId, appendLocationNotice(rationale, report.location));
  }

  // Keyword & resource mappings
  const text = maskedText.toLowerCase();

  if (
    report.resourcesNeeded.includes("rescue_boat") ||
    /\b(?:drowning|dube|beh gaya|capsized|ulte geche|water rising|jol|jal|flood|boat)\b|ডুবে|জল/iu.test(
      text
    )
  ) {
    addCandidate("water_rescue_boat", "Water rescue capability indicated by flood/boat emergency");
  }

  if (
    report.resourcesNeeded.includes("ambulance") ||
    report.injuries.length > 0 ||
    /\b(?:bleeding|khoon|unconscious|behosh|breathing|saans|labour pain|snake|saap|injured|chot)\b|রক্ত|खून|অজ্ঞান|बेहोश|শ্বাস|सांस/iu.test(
      text
    )
  ) {
    addCandidate("ambulance_108", "Emergency medical transport for reported medical/trauma risk");
  }

  if (
    report.resourcesNeeded.includes("medical_team") ||
    /\b(?:insulin|oxygen|diabetic|asthma|sick|medicine|oshudh|bimar)\b/i.test(text)
  ) {
    addCandidate("medical_team", "Medical assessment and medicine support requested");
  }

  if (
    report.resourcesNeeded.includes("fire_service") ||
    /\b(?:fire|aag|collapse|collapsed|buried)\b|আগুন|आग/iu.test(text)
  ) {
    addCandidate("fire_service", "Fire or structural rescue indicated by incident report");
  }

  if (
    report.resourcesNeeded.includes("evacuation") ||
    /\b(?:stuck|stranded|trapped|atke|roof|chad|chhat)\b|ছাদে|आठके|আটকে/iu.test(text)
  ) {
    addCandidate("civil_defence_evacuation", "Evacuation support for stranded people");
  }

  if (
    report.resourcesNeeded.includes("power_restoration") ||
    /\b(?:electricity|power|electric pole)\b/i.test(text)
  ) {
    addCandidate("power_crew", "Power line/electricity hazard or outage reported");
  }

  if (
    report.resourcesNeeded.includes("police") ||
    /\b(?:missing|nikhonj)\b|নিখোঁজ/iu.test(text)
  ) {
    addCandidate("police_assistance", "Police coordination for missing/safety report");
  }

  if (
    report.resourcesNeeded.includes("drinking_water") ||
    /\b(?:drinking water|peene ka pani)\b/i.test(text)
  ) {
    addCandidate("drinking_water", "Potable drinking water requested");
  }

  if (
    report.resourcesNeeded.includes("food") ||
    /\b(?:food|khana|khabar|ration)\b/i.test(text)
  ) {
    addCandidate("relief_food", "Emergency dry food supplies requested");
  }

  if (
    report.resourcesNeeded.includes("shelter") ||
    /\b(?:shelter|ghar toot|sone ki jagah)\b/i.test(text)
  ) {
    addCandidate("relief_shelter", "Temporary shelter needed for displaced people");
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
