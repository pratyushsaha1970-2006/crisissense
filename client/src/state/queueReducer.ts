import type { ExtractedReport, TriageResult } from "../../../server/src/triage/schema.js";

export type OperatorStatus =
  | "Pending"
  | "Confirmed by operator"
  | "Edited by operator"
  | "Rejected";

export interface TriageMeta {
  promptVersion: string;
  model?: string;
  modelUsed?: string;
  aiAvailable: boolean;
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
  | { type: "undoReject"; id: string };

export const initialQueueState: QueueState = {
  items: [],
  meta: null,
  announcement: ""
};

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
    operatorStatus: "Pending"
  };
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case "loaded": {
      const items = action.results.map(cloneResult);
      const criticalCount = items.filter((item) => item.report.urgency === "critical").length;
      const verificationCount = items.filter((item) => item.needsVerification).length;
      return {
        items,
        meta: { ...action.meta },
        announcement: `Triage complete: ${criticalCount} critical, ${verificationCount} need verification`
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
  }
}
