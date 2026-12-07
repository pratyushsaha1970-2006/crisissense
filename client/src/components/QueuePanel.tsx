import type { ExtractedReport } from "../../../server/src/triage/schema.js";
import {
  formatStatusBadgeText,
  type EditPatch,
  type QueueItem,
  type TriageMeta
} from "../state/queueReducer.js";
import { IncidentCard } from "./IncidentCard.js";

type UrgencyLevel = ExtractedReport["urgency"];

const SECTIONS: readonly { key: UrgencyLevel; label: string }[] = [
  { key: "critical", label: "Critical" },
  { key: "high", label: "High" },
  { key: "medium", label: "Medium" },
  { key: "low", label: "Low" }
];

export interface QueuePanelProps {
  items: readonly QueueItem[];
  meta: TriageMeta | null;
  onConfirm: (id: string) => void;
  onEdit: (id: string, patch: EditPatch) => void;
  onReject: (id: string) => void;
  onUndoReject: (id: string) => void;
  onSplit?: (id: string) => void;
  onRetry?: (id: string, text: string) => void | Promise<void>;
  retryingId?: string | null;
  emptyMessage?: string;
}

function sortSectionItems(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => {
    if (a.needsVerification !== b.needsVerification) {
      return Number(b.needsVerification) - Number(a.needsVerification);
    }
    if (a.priorityScore !== b.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    return b.report.confidence - a.report.confidence;
  });
}

function StatusBadge({ meta }: { meta: TriageMeta | null }) {
  if (!meta) {
    return (
      <p className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs sm:text-sm text-slate-200">
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
            clipRule="evenodd"
          />
        </svg>
        <span>No triage run yet</span>
      </p>
    );
  }

  const text = formatStatusBadgeText(meta);

  if (!meta.aiConfigured) {
    return (
      <p className="inline-flex items-center gap-2 rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-100">
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
            clipRule="evenodd"
          />
        </svg>
        <span>{text}</span>
      </p>
    );
  }

  if (meta.mode === "ai") {
    return (
      <p className="inline-flex items-center gap-2 rounded-md border border-emerald-400/60 bg-emerald-950/70 px-3 py-1.5 text-xs sm:text-sm font-medium text-emerald-100">
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
            clipRule="evenodd"
          />
        </svg>
        <span>{text}</span>
      </p>
    );
  }

  return (
    <p className="inline-flex items-center gap-2 rounded-md border border-amber-400/60 bg-amber-950/70 px-3 py-1.5 text-xs sm:text-sm font-medium text-amber-100">
      <svg className="h-4 w-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l6.518 11.591c.75 1.334-.213 2.98-1.742 2.98H3.48c-1.53 0-2.492-1.646-1.743-2.98L8.257 3.1zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-7a1 1 0 00-1 1v3a1 1 0 002 0V7a1 1 0 00-1-1z"
          clipRule="evenodd"
        />
      </svg>
      <span>{text}</span>
    </p>
  );
}

export function QueuePanel({
  items,
  meta,
  onConfirm,
  onEdit,
  onReject,
  onUndoReject,
  onSplit,
  onRetry,
  retryingId = null,
  emptyMessage
}: QueuePanelProps) {
  const activeItems = items.filter(
    (item) => item.operatorStatus !== "Rejected" && item.duplicateOf === null
  );
  const rejectedItems = items.filter((item) => item.operatorStatus === "Rejected");
  const mergedByPrimary = new Map<string, QueueItem[]>();
  for (const item of items) {
    if (item.duplicateOf !== null) {
      const list = mergedByPrimary.get(item.duplicateOf) ?? [];
      list.push(item);
      mergedByPrimary.set(item.duplicateOf, list);
    }
  }

  const countsByUrgency: Record<UrgencyLevel, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0
  };
  let needsVerificationCount = 0;

  for (const item of activeItems) {
    countsByUrgency[item.report.urgency] += 1;
    if (item.needsVerification) {
      needsVerificationCount += 1;
    }
  }

  return (
    <section aria-label="Triage queue" className="space-y-5">
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap gap-2 text-xs sm:text-sm font-medium">
          <span className="rounded-md border border-red-400/60 bg-red-950/70 px-2.5 py-1 text-red-100">
            Critical: {countsByUrgency.critical}
          </span>
          <span className="rounded-md border border-orange-400/60 bg-orange-950/70 px-2.5 py-1 text-orange-100">
            High: {countsByUrgency.high}
          </span>
          <span className="rounded-md border border-yellow-400/60 bg-yellow-950/70 px-2.5 py-1 text-yellow-100">
            Medium: {countsByUrgency.medium}
          </span>
          <span className="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1 text-slate-100">
            Low: {countsByUrgency.low}
          </span>
          <span className="rounded-md border border-amber-400/60 bg-amber-950/70 px-2.5 py-1 text-amber-100">
            Needs verification: {needsVerificationCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge meta={meta} />
          {meta?.deduperStats && (
            <span className="inline-flex items-center rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs sm:text-sm text-slate-200">
              {meta.deduperStats.pairsChecked}{" "}
              {meta.deduperStats.pairsChecked === 1 ? "pair" : "pairs"} checked,{" "}
              {meta.deduperStats.merged} merged
            </span>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/50 p-6 text-center text-sm text-slate-300">
          {emptyMessage ?? "Submit incoming messages on the left to inspect prioritized triage cards."}
        </div>
      ) : (
        <div className="space-y-6">
          {SECTIONS.map(({ key, label }) => {
            const sectionItems = sortSectionItems(
              activeItems.filter((item) => item.report.urgency === key)
            );
            return (
              <section key={key} aria-labelledby={`section-heading-${key}`} className="space-y-3">
                <h2
                  id={`section-heading-${key}`}
                  className="text-base sm:text-lg font-bold text-white border-b border-slate-800 pb-1.5"
                >
                  {label} ({sectionItems.length})
                </h2>
                {sectionItems.length > 0 ? (
                  <div className="space-y-3">
                    {sectionItems.map((item) => (
                      <IncidentCard
                        key={item.id}
                        item={item}
                        mergedReports={mergedByPrimary.get(item.id) ?? []}
                        onConfirm={onConfirm}
                        onEdit={onEdit}
                        onReject={onReject}
                        onUndoReject={onUndoReject}
                        onSplit={onSplit}
                        onRetry={onRetry}
                        isRetrying={retryingId === item.id}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-slate-400">No {label.toLowerCase()} reports.</p>
                )}
              </section>
            );
          })}

          <details className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <summary className="cursor-pointer text-sm font-semibold text-slate-200 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400">
              Rejected ({rejectedItems.length})
            </summary>
            <div className="mt-3 space-y-3">
              {rejectedItems.length > 0 ? (
                rejectedItems.map((item) => (
                  <IncidentCard
                    key={item.id}
                    item={item}
                    onConfirm={onConfirm}
                    onEdit={onEdit}
                    onReject={onReject}
                    onUndoReject={onUndoReject}
                    onRetry={onRetry}
                    isRetrying={retryingId === item.id}
                  />
                ))
              ) : (
                <p className="text-sm text-slate-400">No rejected reports.</p>
              )}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
