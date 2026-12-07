import type { ExtractedReport } from "../../../server/src/triage/schema.js";
import type { EditPatch, QueueItem, TriageMeta } from "../state/queueReducer.js";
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
}

function sortSectionItems(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => {
    if (a.needsVerification !== b.needsVerification) {
      return Number(b.needsVerification) - Number(a.needsVerification);
    }
    return b.report.confidence - a.report.confidence;
  });
}

export function QueuePanel({
  items,
  meta,
  onConfirm,
  onEdit,
  onReject,
  onUndoReject
}: QueuePanelProps) {
  const activeItems = items.filter((item) => item.operatorStatus !== "Rejected");
  const rejectedItems = items.filter((item) => item.operatorStatus === "Rejected");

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

  const modelLabel = meta
    ? meta.aiAvailable
      ? `AI model: ${meta.modelUsed ?? meta.model ?? "unknown"} · prompt ${meta.promptVersion}`
      : "AI unavailable: rule-based estimates"
    : "No triage run yet";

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

        <p className="text-xs sm:text-sm text-slate-300">{modelLabel}</p>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/50 p-6 text-center text-sm text-slate-300">
          Submit incoming messages on the left to inspect prioritized triage cards.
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
                        onConfirm={onConfirm}
                        onEdit={onEdit}
                        onReject={onReject}
                        onUndoReject={onUndoReject}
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
