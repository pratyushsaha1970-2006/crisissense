import { z } from "zod";
import { geminiPrioritizerSchema } from "../triage/geminiSchema.js";
import type { LlmClient } from "../triage/llm.js";
import { loadPrompt } from "../triage/promptBuilder.js";
import {
  URGENCY,
  type ExtractedReport,
  type ResponseTarget,
  type TraceEntry,
  type VulnerableGroup
} from "../triage/schema.js";
import { applyPriorityRules, PRIORITY_RULES_VERSION } from "./priorityRules.js";

export const name = "prioritizer";
export const version = 1;

const PRIORITIZER_TIMEOUT_MS = 20_000;

export const PrioritizerDecisionSchema = z
  .object({
    id: z.string().min(1).max(20),
    urgency: z.enum(URGENCY),
    priorityScore: z.number().int().min(0).max(100),
    reason: z.string().trim().min(1).max(240)
  })
  .strict();

export const PrioritizerResponseSchema = z
  .object({
    decisions: z.array(PrioritizerDecisionSchema).max(50)
  })
  .strict();

export interface PrioritizerItemInput {
  id: string;
  maskedText: string;
  report: ExtractedReport;
  vulnerableGroups: readonly VulnerableGroup[];
}

export interface PrioritizerItemOutput {
  id: string;
  urgency: ExtractedReport["urgency"];
  priorityScore: number;
  responseTarget: ResponseTarget;
  reason: string;
  traceEntry: TraceEntry;
}

export interface PrioritizerRunOptions {
  llm: LlmClient | null;
  useAi: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function escapeTagContent(text: string): string {
  return text.replace(/</g, "＜").replace(/>/g, "＞");
}

export function buildPrioritizerUserContent(items: readonly PrioritizerItemInput[]): string {
  const payload = items.map((item) => ({
    id: item.id,
    text: item.maskedText,
    location: item.report.location,
    peopleCount: item.report.peopleCount,
    injuries: item.report.injuries,
    resourcesNeeded: item.report.resourcesNeeded,
    extractorUrgency: item.report.urgency,
    flags: item.report.flags,
    vulnerableGroups: item.vulnerableGroups
  }));

  const json = escapeTagContent(JSON.stringify(payload));
  return `<reports>\n${json}\n</reports>`;
}

export async function run(
  items: readonly PrioritizerItemInput[],
  options: PrioritizerRunOptions
): Promise<PrioritizerItemOutput[]> {
  if (items.length === 0) {
    return [];
  }

  let aiDecisionsById = new Map<string, z.infer<typeof PrioritizerDecisionSchema>>();
  let aiModelUsed: string | undefined;
  let fallbackReasonNote: string | undefined;

  if (options.useAi && options.llm !== null) {
    const system = loadPrompt(name, version);
    const user = buildPrioritizerUserContent(items);
    const timeoutMs = options.timeoutMs ?? PRIORITIZER_TIMEOUT_MS;

    try {
      const response = await options.llm.generateJson({
        system,
        user,
        jsonSchema: geminiPrioritizerSchema,
        timeoutMs,
        signal: options.signal
      });

      const parsed: unknown = JSON.parse(response.text);
      const validated = PrioritizerResponseSchema.safeParse(parsed);
      if (validated.success) {
        aiModelUsed = response.modelUsed;
        for (const decision of validated.data.decisions) {
          if (!aiDecisionsById.has(decision.id)) {
            aiDecisionsById.set(decision.id, decision);
          }
        }
      } else {
        const issueMsg = validated.error.issues
          .slice(0, 2)
          .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
          .join("; ");
        console.warn(`[prioritizer] invalid AI schema: ${issueMsg}`);
        fallbackReasonNote = `Prioritizer AI unavailable, ${PRIORITY_RULES_VERSION} applied`;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[prioritizer] AI failed: ${msg.slice(0, 200)}`);
      fallbackReasonNote = `Prioritizer AI unavailable, ${PRIORITY_RULES_VERSION} applied`;
    }
  } else if (options.llm !== null && !options.useAi) {
    fallbackReasonNote = `${PRIORITY_RULES_VERSION} applied`;
  } else {
    fallbackReasonNote = `Prioritizer AI unavailable, ${PRIORITY_RULES_VERSION} applied`;
  }

  return items.map((item) => {
    const aiDecision = aiDecisionsById.get(item.id) ?? null;
    const usedAiForItem = aiDecision !== null && aiModelUsed !== undefined;
    const guardrailNote = !usedAiForItem
      ? fallbackReasonNote ?? `Prioritizer AI unavailable, ${PRIORITY_RULES_VERSION} applied`
      : undefined;

    const result = applyPriorityRules({
      maskedText: item.maskedText,
      report: item.report,
      vulnerableGroups: item.vulnerableGroups,
      aiDecision,
      fallbackNote: guardrailNote
    });

    const noteText = result.ruleNotes.length > 0 ? result.ruleNotes.join("; ") : undefined;

    const traceEntry: TraceEntry = usedAiForItem
      ? {
          agent: "Prioritizer",
          version: `v${version}`,
          source: "ai",
          model: aiModelUsed,
          ...(noteText ? { note: noteText } : {})
        }
      : {
          agent: "Prioritizer",
          version: `v${version}`,
          source: "rules",
          ...(noteText ? { note: noteText } : {})
        };

    return {
      id: item.id,
      urgency: result.urgency,
      priorityScore: result.priorityScore,
      responseTarget: result.responseTarget,
      reason: result.reason,
      traceEntry
    };
  });
}
