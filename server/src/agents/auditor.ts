import { z } from "zod";
import { AUDIT_ISSUE_TYPES, geminiAuditorSchema } from "../triage/geminiSchema.js";
import { hasNumberInText } from "../triage/groundCheck.js";
import type { LlmClient } from "../triage/llm.js";
import { loadPrompt } from "../triage/promptBuilder.js";
import type { ExtractedReport, ResourceSuggestion, TraceEntry } from "../triage/schema.js";
import { hasLifeThreatKeyword } from "./priorityRules.js";

export const name = "auditor";
export const version = 1;

const AUDITOR_TIMEOUT_MS = 20_000;
const FIRE_OR_RESCUE_RE =
  /\b(?:fire|aag|flame|smoke|burn|burning|collapse|collapsed|debris|rubble|wall|building|trapped|rescue|electrocution|sparks|chemical|gas leak|bhenge|chapa|atke|dhas|malba|phanse|tree|fallen\s+tree|ped|gaach|branch|road\s+blocked)\b|আগুন|ভেঙে|ধসে|চাপা|আটকে|গাছ|आग|ढह|गिरा|मलबा|फंसे|चिंगारी|केमिकल|पेड़/iu;

export const AuditIssueSchema = z
  .object({
    type: z.enum(AUDIT_ISSUE_TYPES),
    detail: z.string().trim().min(1).max(200)
  })
  .strict();

export const AuditEntrySchema = z
  .object({
    id: z.string().min(1).max(20),
    verdict: z.enum(["pass", "review"]),
    issues: z.array(AuditIssueSchema).max(10)
  })
  .strict();

export const AuditorResponseSchema = z
  .object({
    audits: z.array(AuditEntrySchema).max(50)
  })
  .strict();

export type AuditIssue = z.infer<typeof AuditIssueSchema>;

export interface AuditorItemInput {
  id: string;
  maskedText: string;
  report: ExtractedReport;
  suggestions?: readonly ResourceSuggestion[];
}

export interface AuditorItemOutput {
  id: string;
  issues: AuditIssue[];
  verificationReasons: string[];
  needsVerification: boolean;
  traceEntry: TraceEntry;
}

export interface AuditorRunOptions {
  llm: LlmClient | null;
  useAi: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function escapeTagContent(text: string): string {
  return text.replace(/</g, "＜").replace(/>/g, "＞");
}

export function buildAuditorUserContent(items: readonly AuditorItemInput[]): string {
  const payload = items.map((item) => ({
    id: item.id,
    text: item.maskedText,
    report: {
      location: item.report.location,
      peopleCount: item.report.peopleCount,
      injuries: item.report.injuries,
      urgency: item.report.urgency,
      reason: item.report.reason,
      resourcesNeeded: item.report.resourcesNeeded,
      flags: item.report.flags
    },
    suggestions: item.suggestions ?? []
  }));

  const json = escapeTagContent(JSON.stringify(payload));
  return `<cases>\n${json}\n</cases>`;
}

export function runDeterministicAudit(
  maskedText: string,
  report: ExtractedReport,
  suggestions: readonly ResourceSuggestion[] = []
): AuditIssue[] {
  const issues: AuditIssue[] = [];

  // 1. Check if reason mentions a number not found in the original masked text
  const reasonNumbers = report.reason.match(/\b\d+\b/g) ?? [];
  for (const numStr of reasonNumbers) {
    const num = Number(numStr);
    if (Number.isInteger(num) && !hasNumberInText(num, maskedText)) {
      issues.push({
        type: "reason_mismatch",
        detail: `Reason mentions number ${numStr} not found in message`
      });
      break;
    }
  }

  // 2. fire_service suggested (by Extractor or Planner) with no fire word in text
  const suggestedFire =
    report.resourcesNeeded.includes("fire_service") ||
    suggestions.some((s) => s.unitId === "fire_service");
  if (suggestedFire && !FIRE_OR_RESCUE_RE.test(maskedText)) {
    issues.push({
      type: "resource_mismatch",
      detail: "fire_service suggested with no fire mentioned in message"
    });
  }

  // 3. Critical urgency on an item flagged prank or injection without a life-threat keyword
  const flaggedManip =
    report.flags.includes("possible_prank") || report.flags.includes("prompt_injection");
  if (report.urgency === "critical" && flaggedManip && !hasLifeThreatKeyword(maskedText).matched) {
    issues.push({
      type: "urgency_mismatch",
      detail: "Critical urgency on flagged prank or injection without life threat"
    });
  }

  return issues;
}

export async function run(
  items: readonly AuditorItemInput[],
  options: AuditorRunOptions
): Promise<AuditorItemOutput[]> {
  if (items.length === 0) {
    return [];
  }

  const aiAuditsById = new Map<string, z.infer<typeof AuditEntrySchema>>();
  let aiModelUsed: string | undefined;
  let fallbackNote: string | undefined;

  if (options.useAi && options.llm !== null) {
    const system = loadPrompt(name, version);
    const user = buildAuditorUserContent(items);
    const timeoutMs = options.timeoutMs ?? AUDITOR_TIMEOUT_MS;

    try {
      const response = await options.llm.generateJson({
        system,
        user,
        jsonSchema: geminiAuditorSchema,
        timeoutMs,
        signal: options.signal
      });

      const parsed: unknown = JSON.parse(response.text);
      const validated = AuditorResponseSchema.safeParse(parsed);
      if (validated.success) {
        aiModelUsed = response.modelUsed;
        for (const audit of validated.data.audits) {
          if (!aiAuditsById.has(audit.id)) {
            aiAuditsById.set(audit.id, audit);
          }
        }
      } else {
        const issueMsg = validated.error.issues
          .slice(0, 2)
          .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
          .join("; ");
        console.warn(`[auditor] invalid AI schema: ${issueMsg}`);
        fallbackNote = "Auditor AI unavailable, deterministic checks only";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[auditor] AI failed: ${msg.slice(0, 200)}`);
      fallbackNote = "Auditor AI unavailable, deterministic checks only";
    }
  } else {
    fallbackNote = "Auditor AI unavailable, deterministic checks only";
  }

  return items.map((item) => {
    const deterministicIssues = runDeterministicAudit(
      item.maskedText,
      item.report,
      item.suggestions
    );
    const aiAudit = aiAuditsById.get(item.id);
    const usedAiForItem = aiAudit !== undefined && aiModelUsed !== undefined;

    const combinedIssues: AuditIssue[] = [...deterministicIssues];
    if (aiAudit) {
      for (const issue of aiAudit.issues) {
        const dup = combinedIssues.some(
          (existing) => existing.type === issue.type && existing.detail === issue.detail
        );
        if (!dup) {
          combinedIssues.push(issue);
        }
      }
    }

    const verificationReasons = combinedIssues.map(
      (issue) => `Auditor: ${issue.type}: ${issue.detail}`
    );
    const needsVerification = combinedIssues.length > 0;

    let traceEntry: TraceEntry;
    if (usedAiForItem) {
      const verdictLabel =
        combinedIssues.length > 0 ? `review (${combinedIssues.length} issues)` : "pass";
      traceEntry = {
        agent: "Auditor",
        version: `v${version}`,
        source: "ai",
        model: aiModelUsed,
        note: verdictLabel
      };
    } else {
      traceEntry = {
        agent: "Auditor",
        version: `v${version}`,
        source: "rules",
        note: fallbackNote ?? "Auditor AI unavailable, deterministic checks only"
      };
    }

    return {
      id: item.id,
      issues: combinedIssues,
      verificationReasons,
      needsVerification,
      traceEntry
    };
  });
}
