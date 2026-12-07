import type {
  ExtractedReport,
  ResponseTarget,
  TriageResult
} from "../../../server/src/triage/schema.js";

const RESPONSE_TARGETS: Readonly<Record<ExtractedReport["urgency"], ResponseTarget>> = {
  critical: "15 min",
  high: "1 hour",
  medium: "4 hours",
  low: "12 hours"
};

const DEFAULT_SCORE_BY_URGENCY: Readonly<Record<ExtractedReport["urgency"], number>> = {
  critical: 85,
  high: 65,
  medium: 40,
  low: 10
};

export type OperatorStatus =
  | "Pending"
  | "Confirmed by operator"
  | "Edited by operator"
  | "Rejected";

export interface TriageMeta {
  promptVersion: string;
  aiConfigured: boolean;
  aiResults: number;
  fallbackResults: number;
  cached?: number;
  modelsUsed: string[];
  mode: "ai" | "partial" | "backup";
  circuitOpen: boolean;
}

export interface QueueItem extends TriageResult {
  operatorStatus: OperatorStatus;
  previousStatus?: OperatorStatus;
}

export interface QueueState {
  items: QueueItem[];
  meta: TriageMeta | null;
  announcement: string;
}

export interface EditPatch {
  urgency: ExtractedReport["urgency"];
  location: string | null;
  peopleCount: number | null;
}

export type QueueAction =
  | { type: "loaded"; results: readonly TriageResult[]; meta: TriageMeta }
  | { type: "confirm"; id: string }
  | { type: "edit"; id: string; patch: EditPatch }
  | { type: "reject"; id: string }
  | { type: "undoReject"; id: string }
  | { type: "split"; id: string }
  | { type: "replaceItem"; id: string; result: TriageResult }
  | { type: "announce"; message: string };

export const initialQueueState: QueueState = {
  items: [],
  meta: null,
  announcement: ""
};

export function formatStatusBadgeText(meta: TriageMeta): string {
  if (!meta.aiConfigured) {
    return "AI not configured, rule-based estimates only";
  }

  if (meta.mode === "ai") {
    return `AI live · ${meta.modelsUsed.join(", ")} · prompt ${meta.promptVersion}`;
  }

  if (meta.mode === "partial") {
    const total = meta.aiResults + meta.fallbackResults;
    return `Partial: ${meta.aiResults} of ${total} by AI, rest are rule-based estimates`;
  }

  return "Backup mode: AI busy or unavailable, showing rule-based estimates. Every card needs human verification.";
}

function cloneResult(result: TriageResult): QueueItem {
  return {
    id: result.id,
    originalText: result.originalText,
    report: {
      ...result.report,
      injuries: [...result.report.injuries],
      resourcesNeeded: [...result.report.resourcesNeeded],
      evidence: [...result.report.evidence],
      flags: [...result.report.flags]
    },
    source: result.source,
    needsVerification: result.needsVerification,
    verificationReasons: [...result.verificationReasons],
    vulnerableGroups: [...(result.vulnerableGroups ?? [])],
    priorityScore: result.priorityScore ?? DEFAULT_SCORE_BY_URGENCY[result.report.urgency],
    responseTarget: result.responseTarget ?? RESPONSE_TARGETS[result.report.urgency],
    place: result.place ? { ...result.place } : null,
    placeVerified: result.placeVerified ?? false,
    duplicateOf: result.duplicateOf ?? null,
    duplicates: [...(result.duplicates ?? [])],
    mergeReason: result.mergeReason ?? null,
    suggestions: (result.suggestions ?? []).map((s) => ({ ...s })),
    trace: (result.trace ?? []).map((entry) => ({ ...entry })),
    operatorStatus: "Pending"
  };
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case "loaded": {
      const items = action.results.map(cloneResult);
      const criticalCount = items.filter((item) => item.report.urgency === "critical").length;
      const verificationCount = items.filter((item) => item.needsVerification).length;
      const statusText = formatStatusBadgeText(action.meta);
      return {
        items,
        meta: {
          ...action.meta,
          modelsUsed: [...action.meta.modelsUsed]
        },
        announcement: `Triage complete: ${criticalCount} critical, ${verificationCount} need verification. ${statusText}`
      };
    }

    case "confirm": {
      let found = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id) {
          return item;
        }
        found = true;
        return {
          ...item,
          placeVerified: item.place !== null ? true : item.placeVerified,
          operatorStatus: "Confirmed by operator" as const,
          previousStatus: undefined
        };
      });
      if (!found) {
        return state;
      }
      return {
        ...state,
        items,
        announcement: `Report ${action.id} confirmed by operator`
      };
    }

    case "edit": {
      let found = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id) {
          return item;
        }
        found = true;
        return {
          ...item,
          report: {
            ...item.report,
            urgency: action.patch.urgency,
            location: action.patch.location,
            peopleCount: action.patch.peopleCount
          },
          priorityScore:
            item.report.urgency === action.patch.urgency
              ? item.priorityScore
              : DEFAULT_SCORE_BY_URGENCY[action.patch.urgency],
          responseTarget: RESPONSE_TARGETS[action.patch.urgency],
          place: action.patch.location === null ? null : item.place,
          placeVerified: action.patch.location !== null,
          operatorStatus: "Edited by operator" as const,
          previousStatus: undefined,
          needsVerification: false,
          verificationReasons: []
        };
      });
      if (!found) {
        return state;
      }
      return {
        ...state,
        items,
        announcement: `Report ${action.id} edited by operator`
      };
    }

    case "reject": {
      let found = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id) {
          return item;
        }
        found = true;
        return {
          ...item,
          previousStatus:
            item.operatorStatus === "Rejected" ? item.previousStatus : item.operatorStatus,
          operatorStatus: "Rejected" as const
        };
      });
      if (!found) {
        return state;
      }
      return {
        ...state,
        items,
        announcement: `Report ${action.id} rejected`
      };
    }

    case "undoReject": {
      let found = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id) {
          return item;
        }
        found = true;
        return {
          ...item,
          operatorStatus: item.previousStatus ?? "Pending",
          previousStatus: undefined
        };
      });
      if (!found) {
        return state;
      }
      return {
        ...state,
        items,
        announcement: `Report ${action.id} restored`
      };
    }

    case "split": {
      const target = state.items.find((item) => item.id === action.id);
      if (!target || target.duplicates.length === 0) {
        return state;
      }

      const items = state.items.map((item) => {
        if (item.id === action.id) {
          return {
            ...item,
            duplicates: [],
            mergeReason: null
          };
        }
        if (item.duplicateOf === action.id) {
          return {
            ...item,
            duplicateOf: null,
            mergeReason: null
          };
        }
        return item;
      });

      return {
        ...state,
        items,
        announcement: `Split merged reports from ${action.id}`
      };
    }

    case "replaceItem": {
      let found = false;
      const items = state.items.map((item) => {
        if (item.id !== action.id) {
          return item;
        }
        found = true;
        const cloned = cloneResult(action.result);
        return {
          ...cloned,
          id: action.id,
          report: {
            ...cloned.report,
            id: action.id
          }
        };
      });
      if (!found) {
        return state;
      }
      return {
        ...state,
        items,
        announcement: `Report ${action.id} updated by AI`
      };
    }

    case "announce": {
      return {
        ...state,
        announcement: action.message
      };
    }
  }
}
