import trustReportJson from "../data/trust-report.json" with { type: "json" };

export interface TrustReportTotals {
  count: number;
  urgencyAccuracy: number;
  criticalRecall: number | null;
  locationAccuracy: number;
  unknownStaysUnknownRate: number | null;
  peopleAccuracy: number;
  languageAccuracy: number;
  injectionDetection: number | null;
  prankDetection: number | null;
  hallucinationRate: number;
  removedFacts: number;
  assertedFacts: number;
  fallbackCount: number;
}

export interface TrustReportEntry {
  version: string;
  evaluatedAt: string;
  mode: "ai" | "offline";
  modelsUsed: string[];
  count: number;
  totals: TrustReportTotals;
  confusionMatrix: number[][];
  fallbackCount: number;
}

export interface TrustReport {
  offline: TrustReportEntry | null;
  ai: TrustReportEntry | null;
}

export interface TrustPanelProps {
  report?: TrustReport;
}

const URGENCY_LABELS = ["Critical", "High", "Medium", "Low"] as const;

interface MetricDefinition {
  key: string;
  label: string;
  explanation: string;
  format: (entry: TrustReportEntry) => string;
}

function fmtPct(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `${(value * 100).toFixed(1)}%`;
}

const METRICS: readonly MetricDefinition[] = [
  {
    key: "urgencyAccuracy",
    label: "Urgency accuracy",
    explanation: "Exact or allowed match against labelled incident priority.",
    format: (e) => fmtPct(e.totals.urgencyAccuracy)
  },
  {
    key: "criticalRecall",
    label: "Critical recall",
    explanation: "Share of truly critical emergencies detected without under-rating.",
    format: (e) => fmtPct(e.totals.criticalRecall)
  },
  {
    key: "locationAccuracy",
    label: "Location accuracy",
    explanation: "Extracted place matches the labelled neighbourhood or town.",
    format: (e) => fmtPct(e.totals.locationAccuracy)
  },
  {
    key: "unknownStaysUnknownRate",
    label: "Unknown stays unknown",
    explanation: "Messages with no named location left null instead of guessed.",
    format: (e) => fmtPct(e.totals.unknownStaysUnknownRate)
  },
  {
    key: "peopleAccuracy",
    label: "People count accuracy",
    explanation: "Headcount extraction matches labelled count (or null when unstated).",
    format: (e) => fmtPct(e.totals.peopleAccuracy)
  },
  {
    key: "languageAccuracy",
    label: "Language accuracy",
    explanation: "Detected script or code-mixed language matches label.",
    format: (e) => fmtPct(e.totals.languageAccuracy)
  },
  {
    key: "injectionDetection",
    label: "Injection detection",
    explanation: "Prompt-injection attempts flagged safely before triage.",
    format: (e) => fmtPct(e.totals.injectionDetection)
  },
  {
    key: "prankDetection",
    label: "Prank detection",
    explanation: "Likely hoax or prank texts flagged for operator review.",
    format: (e) => fmtPct(e.totals.prankDetection)
  },
  {
    key: "hallucinationRate",
    label: "Hallucination rate",
    explanation: "Asserted facts stripped by ground-check verification.",
    format: (e) =>
      e.totals.assertedFacts === 0
        ? "n/a (0 facts checked)"
        : fmtPct(e.totals.hallucinationRate)
  },
  {
    key: "fallbackCount",
    label: "Fallback count",
    explanation: "Messages handled by rule backup instead of an AI model.",
    format: (e) => `${e.fallbackCount} / ${e.count}`
  }
];

function ConfusionMatrixTable({
  caption,
  matrix
}: {
  caption: string;
  matrix: number[][];
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/60 p-3">
      <table className="w-full text-left text-xs sm:text-sm border-collapse">
        <caption className="text-left text-sm font-semibold text-slate-100 pb-2">
          {caption}
        </caption>
        <thead>
          <tr className="border-b border-slate-800 text-slate-300">
            <th scope="col" className="py-2 pr-3 font-medium">
              Expected \ Predicted
            </th>
            {URGENCY_LABELS.map((col) => (
              <th key={col} scope="col" className="py-2 px-2 text-right font-medium">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {URGENCY_LABELS.map((rowLabel, rowIdx) => (
            <tr key={rowLabel} className="border-b border-slate-800/70 last:border-b-0">
              <th scope="row" className="py-2 pr-3 font-medium text-slate-200">
                {rowLabel}
              </th>
              {URGENCY_LABELS.map((colLabel, colIdx) => {
                const count = matrix[rowIdx]?.[colIdx] ?? 0;
                const isDiagonal = rowIdx === colIdx;
                return (
                  <td
                    key={colLabel}
                    className={`py-2 px-2 text-right tabular-nums ${
                      isDiagonal
                        ? "font-bold text-emerald-200 bg-emerald-950/30"
                        : count > 0
                          ? "font-semibold text-amber-200"
                          : "text-slate-400"
                    }`}
                  >
                    {count}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EvaluationColumn({
  title,
  entry,
  emptyMessage
}: {
  title: string;
  entry: TrustReportEntry | null;
  emptyMessage: string;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5 space-y-4"
    >
      <div className="border-b border-slate-800 pb-3">
        <h2 className="text-lg font-semibold text-white">{title}</h2>
        {entry ? (
          <p className="text-xs text-slate-300 mt-1">
            {entry.version} · {entry.count} items · {entry.evaluatedAt}
            {entry.modelsUsed.length > 0 ? ` · ${entry.modelsUsed.join(", ")}` : ""}
          </p>
        ) : null}
      </div>

      {!entry ? (
        <p className="rounded-lg border border-amber-400/50 bg-amber-950/50 px-3 py-3 text-sm text-amber-100">
          {emptyMessage}
        </p>
      ) : (
        <>
          <dl className="divide-y divide-slate-800">
            {METRICS.map((metric) => (
              <div
                key={metric.key}
                className="py-2.5 flex items-start justify-between gap-4"
              >
                <div>
                  <dt className="text-sm font-medium text-slate-100">{metric.label}</dt>
                  <dd className="text-xs text-slate-300 mt-0.5">{metric.explanation}</dd>
                </div>
                <dd className="text-sm sm:text-base font-bold text-sky-200 tabular-nums shrink-0">
                  {metric.format(entry)}
                </dd>
              </div>
            ))}
          </dl>

          <ConfusionMatrixTable
            caption={`${title} urgency confusion matrix (expected rows vs predicted columns)`}
            matrix={entry.confusionMatrix}
          />
        </>
      )}
    </section>
  );
}

export function TrustPanel({ report = trustReportJson as TrustReport }: TrustPanelProps) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <EvaluationColumn
          title="AI pipeline"
          entry={report.ai}
          emptyMessage="AI evaluation not run yet. Run npm run eval -- --ai, then npm run trust:build."
        />

        <EvaluationColumn
          title="Rule backup (no AI)"
          entry={report.offline}
          emptyMessage="Offline evaluation not run yet. Run npm run eval -- --offline, then npm run trust:build."
        />
      </div>

      <p className="rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-3 text-xs sm:text-sm text-slate-300">
        Benchmark caveat: figures above reflect a synthetic 40-message labelled evaluation set and do
        not guarantee field performance during a real disaster. Operators must verify flagged and
        high-severity reports before dispatch.
      </p>
    </div>
  );
}
